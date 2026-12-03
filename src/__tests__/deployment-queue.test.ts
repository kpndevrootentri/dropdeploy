import type { DeploymentJob } from '@/types/deployment.types';

Object.assign(process.env, {
  DATABASE_URL: 'postgresql://x@localhost/x',
  JWT_SECRET: 'x'.repeat(32),
  ENV_ENCRYPTION_KEY: '0'.repeat(64),
  BASE_DOMAIN: 'app.test',
  NEXT_PUBLIC_BASE_DOMAIN: 'app.test',
});

/** BullMQ's deployment queue: the job's state, and the calls the adapter makes. */
const mockBullQueue = {
  getJobState: jest.fn<Promise<string>, [string]>(async () => 'unknown'),
  remove: jest.fn(async () => 1),
  add: jest.fn(async (_name: string, _data: unknown, opts: { jobId: string }) => ({ id: opts.jobId })),
};
jest.mock('bullmq', () => ({ Queue: class { constructor() { return mockBullQueue; } } }));
const mockRedis = { set: jest.fn(async () => 'OK'), del: jest.fn(async () => 1) };
jest.mock('@/lib/redis', () => ({ withRedisTimeout: jest.requireActual('@/lib/redis').withRedisTimeout, getRedisConnection: () => mockRedis }));
jest.mock('@/services/notification', () => ({ notificationService: { deploymentFinished: async () => undefined } }));
const mockLog = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.mock('@/lib/logger', () => ({ createLogger: () => mockLog }));
const mockUpdateMany = jest.fn<Promise<{ count: number }>, [unknown]>(async () => ({ count: 0 }));
jest.mock('@/lib/prisma', () => ({ prisma: { deployment: { updateMany: (args: unknown) => mockUpdateMany(args) } } }));

// Required, not imported: the env above must be set before the services read their config.
/* eslint-disable @typescript-eslint/no-require-imports */
const { DeploymentService } = require('@/services/deployment/deployment.service');
const { DeploymentRepository } = require('@/repositories/deployment.repository');
const { deploymentQueueAdapter } = require('@/lib/queue');
/* eslint-enable @typescript-eslint/no-require-imports */

beforeEach(() => jest.clearAllMocks());

describe('superseding or cancelling a queued deployment', () => {
  /** Deployment dep-1, QUEUED when the service reads it; `claimed`: a worker claims it right after that read. */
  function setup({ claimed = false } = {}) {
    const older = { id: 'dep-1', projectId: 'p1', status: 'QUEUED' };
    const read = async () => {
      const snapshot = { ...older };
      if (claimed) older.status = 'BUILDING';
      return snapshot;
    };
    const deploymentRepo = {
      findQueuedDeploymentForProject: jest.fn(read),
      findByIdWithProject: jest.fn(async () => ({ ...(await read()), project: { userId: 'u1' } })),
      findById: jest.fn(async () => ({ ...older })),
      cancelIfQueued: jest.fn(async () => {
        if (older.status !== 'QUEUED') return false; // as the real one's where clause
        older.status = 'CANCELLED';
        return true;
      }),
      update: jest.fn(),
      findBuildingDeployment: jest.fn(async () => (older.status === 'BUILDING' ? older : null)),
      create: jest.fn(async (data: Record<string, unknown>) => ({ id: 'dep-2', ...data })),
    };
    const service = new DeploymentService(deploymentRepo, { findStopState: async () => null }, deploymentQueueAdapter, {}, {}, {});
    return { service, older, deploymentRepo };
  }
  /** The row is marked CANCELLED before its job is removed: a job left behind cannot build a CANCELLED row. */
  const rowThenJob = (deploymentRepo: ReturnType<typeof setup>['deploymentRepo']) =>
    expect(deploymentRepo.cancelIfQueued.mock.invocationCallOrder[0]).toBeLessThan(mockBullQueue.remove.mock.invocationCallOrder[0]);

  it('a new deploy cancels the queued one, then removes its job, and queues itself', async () => {
    const { service, older, deploymentRepo } = setup();
    await expect(service.createAdminDeployment('p1')).resolves.toMatchObject({ queued: false });
    expect(older.status).toBe('CANCELLED');
    expect(mockBullQueue.remove).toHaveBeenCalledWith('dep-1');
    rowThenJob(deploymentRepo);
    expect(mockBullQueue.add).toHaveBeenCalledWith('deploy', { deploymentId: 'dep-2', projectId: 'p1' }, { jobId: 'dep-2' });
  });

  it('a new deploy leaves one a worker has claimed building, with its job, and waits behind it', async () => {
    const { service, older, deploymentRepo } = setup({ claimed: true });
    await expect(service.createAdminDeployment('p1')).resolves.toMatchObject({ queued: true });
    expect(older.status).toBe('BUILDING');
    expect(mockBullQueue.remove).not.toHaveBeenCalled();
    expect(deploymentRepo.update).not.toHaveBeenCalled();
    expect(mockBullQueue.add).not.toHaveBeenCalled();
  });

  it('cancelling a queued deployment marks it cancelled, then removes its job', async () => {
    const { service, deploymentRepo } = setup();
    await expect(service.cancelDeployment('dep-1', 'u1')).resolves.toMatchObject({ id: 'dep-1', status: 'CANCELLED' });
    expect(mockBullQueue.remove).toHaveBeenCalledWith('dep-1');
    rowThenJob(deploymentRepo);
  });

  it('cancelling one a worker claimed after the read is refused, as for any deployment past QUEUED, and keeps its job', async () => {
    const { service, older, deploymentRepo } = setup({ claimed: true });
    await expect(service.cancelDeployment('dep-1', 'u1')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: 'Only QUEUED deployments can be cancelled (current status: BUILDING)',
    });
    expect(older.status).toBe('BUILDING');
    expect(mockBullQueue.remove).not.toHaveBeenCalled();
    expect(deploymentRepo.update).not.toHaveBeenCalled();
  });

  it('a job removal that fails (Redis down) does not fail the cancel or the new deploy: the row is already cancelled', async () => {
    const cancel = setup();
    mockBullQueue.remove.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    await expect(cancel.service.cancelDeployment('dep-1', 'u1')).resolves.toMatchObject({ status: 'CANCELLED' });

    const supersede = setup();
    mockBullQueue.remove.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    await expect(supersede.service.createAdminDeployment('p1')).resolves.toMatchObject({ queued: false });
    expect(supersede.older.status).toBe('CANCELLED');
  });

  it('a Redis that never answers (down, commands queued) does not hold up a new deploy: the row is created and waits unqueued', async () => {
    jest.useFakeTimers();
    try {
      const hang = () => new Promise<never>(() => {});
      mockRedis.set.mockImplementationOnce(hang);
      mockRedis.del.mockImplementationOnce(hang);
      mockBullQueue.remove.mockImplementationOnce(hang);
      mockBullQueue.getJobState.mockImplementationOnce(hang);
      const { service, older } = setup();
      const result = service.createAdminDeployment('p1');
      await jest.advanceTimersByTimeAsync(8_000); // lock, job removal, queueing and unlock each give up after 2s
      await expect(result).resolves.toMatchObject({ deployment: { id: 'dep-2', status: 'QUEUED' }, queued: false });
      expect(older.status).toBe('CANCELLED');
      expect(mockBullQueue.add).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('the cancel only changes a row that is still QUEUED', async () => {
    await expect(new DeploymentRepository().cancelIfQueued('dep-1')).resolves.toBe(false);
    expect(mockUpdateMany).toHaveBeenCalledWith({ where: { id: 'dep-1', status: 'QUEUED' }, data: { status: 'CANCELLED', completedAt: expect.any(Date) } });
  });
});

describe('queueing a deployment job', () => {
  const job: DeploymentJob = { deploymentId: 'dep-1', projectId: 'p1' };

  it.each(['completed', 'failed'])("first removes a %s job of an earlier attempt, whose id BullMQ would otherwise ignore the add for", async (state) => {
    mockBullQueue.getJobState.mockResolvedValueOnce(state);
    await deploymentQueueAdapter.add(job);
    expect(mockBullQueue.remove).toHaveBeenCalledWith('dep-1');
    expect(mockBullQueue.add).toHaveBeenCalledWith('deploy', job, { jobId: 'dep-1' });
    expect(mockBullQueue.remove.mock.invocationCallOrder[0]).toBeLessThan(mockBullQueue.add.mock.invocationCallOrder[0]);
  });

  it.each(['waiting', 'active', 'delayed'])('leaves a %s job alone, so a second add for the same deployment is a no-op', async (state) => {
    mockBullQueue.getJobState.mockResolvedValueOnce(state);
    await expect(deploymentQueueAdapter.add(job)).resolves.toBe(false);
    expect(mockBullQueue.remove).not.toHaveBeenCalled();
    expect(mockBullQueue.add).not.toHaveBeenCalled();
  });

  it('adds the job, under the deployment id, when it has none', async () => {
    await expect(deploymentQueueAdapter.add(job)).resolves.toBe(true);
    expect(mockBullQueue.remove).not.toHaveBeenCalled();
    expect(mockBullQueue.add).toHaveBeenCalledWith('deploy', job, { jobId: 'dep-1' });
  });

  it("removing a job a worker holds resolves: BullMQ's Queue.remove returns 0 for a locked job", async () => {
    mockBullQueue.remove.mockResolvedValueOnce(0);
    await expect(deploymentQueueAdapter.remove('dep-1')).resolves.toBeUndefined();
    expect(mockBullQueue.remove).toHaveBeenCalledWith('dep-1');
  });

  it.each([
    ['waiting', true], ['active', true], ['delayed', true], ['prioritized', true],
    ['completed', false], ['failed', false], ['unknown', false],
  ])('reports a %s job as pending: %s', async (state, pending) => {
    mockBullQueue.getJobState.mockResolvedValueOnce(state);
    await expect(deploymentQueueAdapter.isPending('dep-1')).resolves.toBe(pending);
    expect(mockBullQueue.getJobState).toHaveBeenCalledWith('dep-1');
  });
});

describe('queueing deployments left QUEUED without a job', () => {
  const MINUTE = 60_000;
  /** BullMQ keeps one job per jobId: an add for an id it holds is ignored. */
  const jobs = new Map<string, string>();
  beforeEach(() => {
    jobs.clear();
    mockBullQueue.getJobState.mockImplementation(async (id: string) => jobs.get(id) ?? 'unknown');
    mockBullQueue.add.mockImplementation(async (_name, _data, opts) => {
      if (!jobs.has(opts.jobId)) jobs.set(opts.jobId, 'waiting');
      return { id: opts.jobId };
    });
  });
  afterAll(() => {
    mockBullQueue.getJobState.mockImplementation(async () => 'unknown');
    mockBullQueue.add.mockImplementation(async (_name, _data, opts) => ({ id: opts.jobId }));
  });

  /** Each row: the deployment as listed, `waitedMs` since it became QUEUED, and its status when read again. */
  function setup(rows: { id: string; waitedMs: number; statusNow?: string }[]) {
    const listed = rows.map(({ id, waitedMs }) => ({ id, projectId: `p-${id}`, status: 'QUEUED', updatedAt: new Date(Date.now() - waitedMs) }));
    const deploymentRepo = {
      markBuildingAsFailed: jest.fn(async () => []),
      findAllOrphanedQueuedDeployments: jest.fn(async () => listed),
      findById: jest.fn(async (id: string) => ({ id, status: rows.find((r) => r.id === id)?.statusNow ?? 'QUEUED' })),
    };
    const service = new DeploymentService(deploymentRepo, {}, deploymentQueueAdapter, {}, {}, {});
    return { service, deploymentRepo };
  }
  const queued = () => mockBullQueue.add.mock.calls.map(([, data]) => data as DeploymentJob);

  it('queues one QUEUED longer than the wait, and leaves one queued a moment ago', async () => {
    const { service } = setup([{ id: 'dep-old', waitedMs: MINUTE + 1_000 }, { id: 'dep-new', waitedMs: 5_000 }]);
    await service.requeueOrphanedDeployments(MINUTE);
    expect(queued()).toEqual([{ deploymentId: 'dep-old', projectId: 'p-dep-old' }]);
    expect(mockBullQueue.add).toHaveBeenCalledWith('deploy', expect.anything(), { jobId: 'dep-old' });
    expect(mockLog.info).toHaveBeenCalledWith('Queued a deployment that was waiting without a job', { deploymentId: 'dep-old' });
  });

  it('does not add a second job for one whose job is still waiting, run after run', async () => {
    const { service } = setup([{ id: 'dep-old', waitedMs: 2 * MINUTE }]);
    jobs.set('dep-old', 'waiting'); // queued fine; just waiting for a free worker slot
    await service.requeueOrphanedDeployments(MINUTE);
    await service.requeueOrphanedDeployments(MINUTE);
    expect(mockBullQueue.add).not.toHaveBeenCalled();
    expect(jobs.size).toBe(1);
    expect(mockLog.info).not.toHaveBeenCalled();
  });

  it('adds a missing job once: the next run finds it waiting', async () => {
    const { service } = setup([{ id: 'dep-old', waitedMs: 2 * MINUTE }]);
    await service.requeueOrphanedDeployments(MINUTE);
    await service.requeueOrphanedDeployments(MINUTE);
    expect(mockBullQueue.add).toHaveBeenCalledTimes(1);
    expect(jobs.get('dep-old')).toBe('waiting');
  });

  it('leaves one that has left QUEUED since the list was read: a job that already ran it is not replaced', async () => {
    const { service } = setup([{ id: 'dep-old', waitedMs: 2 * MINUTE, statusNow: 'FAILED' }]);
    jobs.set('dep-old', 'completed');
    await service.requeueOrphanedDeployments(MINUTE);
    expect(mockBullQueue.getJobState).not.toHaveBeenCalled();
    expect(mockBullQueue.remove).not.toHaveBeenCalled();
    expect(mockBullQueue.add).not.toHaveBeenCalled();
  });

  it('a Redis that fails or never answers is logged per deployment, the others still tried, and the next run tries again', async () => {
    jest.useFakeTimers();
    try {
      const { service } = setup([{ id: 'dep-a', waitedMs: 2 * MINUTE }, { id: 'dep-b', waitedMs: 2 * MINUTE }]);
      mockBullQueue.getJobState.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
      mockBullQueue.getJobState.mockImplementationOnce(() => new Promise<never>(() => {}));
      const run = service.requeueOrphanedDeployments(MINUTE);
      await jest.advanceTimersByTimeAsync(2_000);
      await expect(run).resolves.toBeUndefined();
      expect(mockLog.error.mock.calls).toEqual([
        ['Failed to queue a waiting deployment', { deploymentId: 'dep-a', error: 'Error: connect ECONNREFUSED' }],
        ['Failed to queue a waiting deployment', { deploymentId: 'dep-b', error: 'Error: No answer within 2000ms' }],
      ]);
      expect(mockBullQueue.add).not.toHaveBeenCalled();

      await service.requeueOrphanedDeployments(MINUTE);
      expect(queued().map((d) => d.deploymentId)).toEqual(['dep-a', 'dep-b']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('on worker startup queues every orphaned deployment without waiting', async () => {
    const { service } = setup([{ id: 'dep-new', waitedMs: 0 }]);
    await service.recoverStuckDeployments();
    expect(queued()).toEqual([{ deploymentId: 'dep-new', projectId: 'p-dep-new' }]);
  });
});
