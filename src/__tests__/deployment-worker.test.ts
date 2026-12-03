import type { Job } from 'bullmq';
import type { DeploymentJob } from '@/types/deployment.types';

type Handler = (...args: unknown[]) => void;
/** Each BullMQ Worker the module starts: its queue name, job processor and event handlers. */
const mockWorkers: { name: string; processor: (job: unknown) => Promise<unknown>; handlers: Record<string, Handler> }[] = [];
jest.mock('bullmq', () => ({
  Worker: class {
    handlers: Record<string, Handler> = {};
    constructor(public name: string, public processor: (job: unknown) => Promise<unknown>) { mockWorkers.push(this); }
    on(event: string, handler: Handler) { this.handlers[event] = handler; return this; }
  },
}));
const mockBuild = jest.fn();
const mockEnqueueNext = jest.fn<Promise<void>, [string]>(async () => undefined);
/** Startup steps in the order they ran. */
const mockStartup: string[] = [];
jest.mock('@/services/deployment', () => ({
  deploymentService: {
    recoverStuckDeployments: async () => { mockStartup.push('recover'); },
    // Rejects: a Docker error here must not keep the worker from starting.
    settleLeftoverCandidates: async () => { mockStartup.push('candidates'); throw new Error('docker down'); },
    clearOldBuildLogs: async () => 0,
    buildAndDeploy: (...args: unknown[]) => mockBuild(...args),
    enqueueNextForProject: (projectId: string) => mockEnqueueNext(projectId),
  },
}));
const mockLogError = jest.fn();
const mockLogInfo = jest.fn();
jest.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: (...args: unknown[]) => mockLogInfo(...args), warn: () => undefined, error: (...args: unknown[]) => mockLogError(...args) }),
}));
const mockPrune = jest.fn<Promise<number>, []>(async () => 12);
jest.mock('@/services/admin/admin-tools.service', () => ({ adminToolsService: { pruneOldProxyHits: () => mockPrune() } }));
jest.mock('@/lib/redis', () => ({ getRedisConnection: () => ({ set: async () => 'OK', del: async () => 1 }) }));
jest.mock('@/lib/config', () => ({ getConfig: () => ({ BULLMQ_JOB_TIMEOUT_MS: 1000, BULLMQ_CONCURRENCY: 1 }) }));
jest.mock('@/lib/queue', () => ({ NOTIFICATION_QUEUE: 'notifications' }));
jest.mock('@/lib/docker-ops', () => ({ DOCKER_OPS_QUEUE: 'docker-ops' }));
jest.mock('@/workers/docker-ops.processor', () => ({ processDockerOp: async () => undefined }));
jest.mock('@/services/notification', () => ({ notificationService: { deliver: async () => undefined } }));
jest.mock('@/services/health', () => ({
  containerHealthService: { sweep: async () => undefined },
  diskAlertService: { check: async () => undefined },
  DISK_CHECK_INTERVAL_MS: 60_000,
  HEALTH_SWEEP_INTERVAL_MS: 60_000,
}));

const job = { data: { deploymentId: 'dep-1', projectId: 'p1' } } as Job<DeploymentJob>;
const deployments = () => mockWorkers.find((w) => w.name === 'deployments')!;
const DAY_MS = 24 * 60 * 60 * 1000;
let startupPrunes = 0;

beforeAll(async () => {
  jest.useFakeTimers();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/workers/deployment.worker');
  await jest.advanceTimersByTimeAsync(0);
  startupPrunes = mockPrune.mock.calls.length;
});
afterAll(() => jest.useRealTimers());
beforeEach(() => mockEnqueueNext.mockClear());

describe('the deployment worker starts the deploy held behind a build', () => {
  it('once the real build ends, after a duplicate run of its job was skipped', async () => {
    mockBuild.mockResolvedValueOnce(null); // the duplicate: the claim refused it
    await deployments().processor(job);
    await jest.advanceTimersByTimeAsync(0);
    mockEnqueueNext.mockClear(); // harmless then: the real run's row is still BUILDING

    let finish!: (result: null) => void;
    mockBuild.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const run = deployments().processor(job);
    await jest.advanceTimersByTimeAsync(0);
    expect(mockEnqueueNext).not.toHaveBeenCalled();
    finish(null);
    await run;
    await jest.advanceTimersByTimeAsync(0);
    expect(mockEnqueueNext.mock.calls).toEqual([['p1']]);
  });

  it('once a timed-out build has finished failing, not when the timeout gives up on it', async () => {
    let fail!: (err: Error) => void;
    mockBuild.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    const run = expect(deployments().processor(job)).rejects.toThrow('Job timed out after 1000ms');
    await jest.advanceTimersByTimeAsync(1000);
    await run;
    expect(mockEnqueueNext).not.toHaveBeenCalled(); // the row is still BUILDING until the build's own catch marks it FAILED
    fail(new Error('The operation was aborted'));
    await jest.advanceTimersByTimeAsync(0);
    expect(mockEnqueueNext.mock.calls).toEqual([['p1']]);
  });

  it("not from the 'completed' and 'failed' events, which a run whose lock was lost never gets", () => {
    deployments().handlers.completed({ id: 'dep-1', data: { projectId: 'p1' } });
    deployments().handlers.failed({ id: 'dep-1', data: { projectId: 'p1' } }, new Error('boom'));
    expect(mockEnqueueNext).not.toHaveBeenCalled();
  });
});

it('settles leftover candidate containers after stale-build recovery, starting the workers even when that fails', () => {
  expect(mockStartup).toEqual(['recover', 'candidates']);
  expect(mockLogError).toHaveBeenCalledWith('Settling leftover candidate containers failed', { error: 'Error: docker down' });
  expect(deployments()).toBeDefined();
});

it("logs BullMQ's worker errors with the project's logger", () => {
  deployments().handlers.error(new Error('Missing lock for job dep-1. moveToFinished'));
  expect(mockLogError).toHaveBeenCalledWith('Deployment worker error', { error: 'Missing lock for job dep-1. moveToFinished' });
});

describe('the deployment worker prunes old proxy hits', () => {
  beforeEach(() => {
    mockPrune.mockClear();
    mockLogInfo.mockClear();
    mockLogError.mockClear();
  });

  it('once at startup', () => {
    expect(startupPrunes).toBe(1);
  });

  it('again every day on the build-log retention timer, logging the total deleted', async () => {
    await jest.advanceTimersByTimeAsync(DAY_MS);
    expect(mockPrune).toHaveBeenCalledTimes(1);
    expect(mockLogInfo).toHaveBeenCalledWith('Pruned old proxy hits', { deleted: 12 });
  });

  it('logs a failed run and tries again the next day', async () => {
    mockPrune.mockRejectedValueOnce(new Error('db down'));
    await jest.advanceTimersByTimeAsync(DAY_MS);
    expect(mockLogError).toHaveBeenCalledWith('Pruning old proxy hits failed', { error: 'Error: db down' });
    await jest.advanceTimersByTimeAsync(DAY_MS);
    expect(mockPrune).toHaveBeenCalledTimes(2);
  });
});
