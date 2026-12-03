import { createHmac } from 'crypto';
import { NextRequest } from 'next/server';

// Redis holds the enqueue lock and the webhook's delivery IDs.
jest.mock('@/lib/redis', () => ({
  withRedisTimeout: jest.requireActual('@/lib/redis').withRedisTimeout,
  getRedisConnection: () => ({ set: async () => 'OK', del: async () => 1, publish: async () => 1 }),
}));
jest.mock('@/repositories/audit-log.repository', () => ({ auditLogRepository: { create: async () => ({}) } }));
// A failed deploy queues its notifications; the real service would reach for a database.
jest.mock('@/services/notification', () => ({ notificationService: { deploymentFinished: async () => {} } }));
jest.mock('@/services/webhook', () => ({
  webhookService: {
    findProjectsForPush: async () => [{ id: 'p1', userId: 'owner', user: { role: 'USER' } }],
    getSecret: () => 'secret',
  },
}));
// The webhook route gets the real service below, so the refusal is the service's own.
jest.mock('@/services/deployment', () => ({
  deploymentService: { createDeploymentFromWebhook: (id: string) => mockService.createDeploymentFromWebhook(id) },
}));

import { DeploymentService } from '@/services/deployment/deployment.service';
import { POST as webhook } from '@/app/api/webhooks/github/route';

const mockStopState = { stoppedAt: null as Date | null, user: { suspendedAt: null as Date | null } };
const projectRepo = {
  findById: jest.fn(async () => ({ id: 'p1', userId: 'owner' })),
  findStopState: jest.fn(async () => mockStopState),
};
const deploymentRepo = {
  create: jest.fn(async () => ({ id: 'd-new' })),
  findQueuedDeploymentForProject: jest.fn(async () => null),
  findBuildingDeployment: jest.fn(async () => null),
};
const mockService = new DeploymentService(
  deploymentRepo as never, projectRepo as never, { add: jest.fn() } as never, {} as never, {} as never, {} as never,
);

function push(): NextRequest {
  const body = JSON.stringify({ ref: 'refs/heads/main', repository: { full_name: 'o/r' } });
  return new NextRequest('http://localhost:3001/api/webhooks/github', {
    method: 'POST',
    body,
    headers: {
      'x-github-event': 'push',
      'x-github-delivery': 'delivery-1',
      'x-hub-signature-256': 'sha256=' + createHmac('sha256', 'secret').update(body).digest('hex'),
    },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockStopState.stoppedAt = null;
  mockStopState.user.suspendedAt = null;
});

describe('deploys of a taken-down site', () => {
  it('refuses the owner while an admin has the site stopped', async () => {
    mockStopState.stoppedAt = new Date();
    await expect(mockService.createDeployment('p1', 'owner')).rejects.toMatchObject({
      statusCode: 403,
      message: 'An admin stopped this site. Ask an admin to restart it.',
    });
    expect(deploymentRepo.create).not.toHaveBeenCalled();
  });

  it('refuses the owner while their account is suspended', async () => {
    mockStopState.user.suspendedAt = new Date();
    await expect(mockService.createDeployment('p1', 'owner')).rejects.toMatchObject({
      statusCode: 403,
      message: 'This account is suspended.',
    });
    expect(deploymentRepo.create).not.toHaveBeenCalled();
  });

  it('skips a stopped project on a push webhook and still answers 202', async () => {
    mockStopState.stoppedAt = new Date();
    const res = await webhook(push());
    expect(res.status).toBe(202);
    expect((await res.json()).data.triggered).toBe(0);
    expect(deploymentRepo.create).not.toHaveBeenCalled();
  });

  it("still lets an admin redeploy a stopped site", async () => {
    mockStopState.stoppedAt = new Date();
    await mockService.createAdminDeployment('p1');
    expect(deploymentRepo.create).toHaveBeenCalledWith({ projectId: 'p1', status: 'QUEUED' });
  });

  it('refuses an admin redeploy while the owner is suspended', async () => {
    mockStopState.user.suspendedAt = new Date();
    await expect(mockService.createAdminDeployment('p1')).rejects.toMatchObject({
      statusCode: 409,
      message: 'The owner is suspended. Reinstate them first.',
    });
    expect(deploymentRepo.create).not.toHaveBeenCalled();
  });
});

describe('a deploy about to go live', () => {
  const createdAt = new Date('2026-11-30T10:00:00Z');

  /** A rollback deployment: it skips clone and build and goes straight to the container. */
  function build() {
    const project = { id: 'p1', slug: 'shop', type: 'NODEJS', useStaticHosting: false, githubUrl: 'https://github.com/o/shop', userId: 'owner' };
    const deploymentRepo = {
      findByIdWithProject: jest.fn(async () => ({ id: 'dep-2', rollbackOfId: 'dep-1', createdAt, project })),
      findById: jest.fn(async () => ({ id: 'dep-1', projectId: 'p1', imageTag: 'dropdeploy/shop:d-dep-1', commitHash: 'abc1234' })),
      update: jest.fn(async () => ({})),
      claimForBuild: jest.fn(async () => true),
      markFailed: jest.fn(async () => true),
      activate: jest.fn(async () => ({})),
      findActiveContainerPorts: jest.fn(async () => []),
      findWithRetainedImages: jest.fn(async () => []),
    };
    const docker = {
      startContainer: jest.fn(async () => 4000),
      waitUntilReady: jest.fn(async () => undefined),
      stopAndRemoveContainer: jest.fn(async () => undefined),
      promoteContainer: jest.fn(async () => undefined),
      removeSupersededImages: jest.fn(async () => undefined),
      removeImage: jest.fn(async () => undefined),
    };
    const envVar = { resolveForDeployment: async () => ({}) };
    const service = new DeploymentService(
      deploymentRepo as never, projectRepo as never, {} as never, docker as never, {} as never, envVar as never,
    );
    return { service, deploymentRepo, docker };
  }

  it.each([
    ['an admin stopped the site', () => { mockStopState.stoppedAt = new Date(createdAt.getTime() + 60_000); }, 'An admin stopped this site during the deploy.'],
    ['the owner was suspended', () => { mockStopState.user.suspendedAt = new Date(); }, 'This account is suspended.'],
  ])('fails before any work when %s after the deploy was queued', async (_, takeDown, reason) => {
    takeDown();
    const { service, deploymentRepo, docker } = build();
    await expect(service.buildAndDeploy('dep-2')).rejects.toThrow(reason);
    expect(deploymentRepo.findById).not.toHaveBeenCalled();
    expect(docker.startContainer).not.toHaveBeenCalled();
    expect(deploymentRepo.markFailed).toHaveBeenCalledWith('dep-2', expect.objectContaining({ failureReason: reason }));
  });

  it('aborts and removes the candidate container when an admin stopped the site during the build', async () => {
    // Not yet stopped when the build starts; stopped by the time it is about to go live.
    projectRepo.findStopState.mockResolvedValueOnce({ stoppedAt: null, user: { suspendedAt: null } });
    mockStopState.stoppedAt = new Date(createdAt.getTime() + 60_000);
    const { service, deploymentRepo, docker } = build();
    await expect(service.buildAndDeploy('dep-2')).rejects.toThrow('An admin stopped this site during the deploy.');
    expect(docker.stopAndRemoveContainer).toHaveBeenCalledWith(expect.stringMatching(/^dropdeploy-shop-next-/));
    expect(deploymentRepo.activate).not.toHaveBeenCalled();
    expect(docker.promoteContainer).not.toHaveBeenCalled();
    expect(deploymentRepo.markFailed).toHaveBeenCalledWith('dep-2', expect.objectContaining({
      failureReason: 'An admin stopped this site during the deploy.',
    }));
  });

  it('goes live over a stop older than the deployment, as an admin redeploy of a stopped site does', async () => {
    mockStopState.stoppedAt = new Date(createdAt.getTime() - 60_000);
    const { service, deploymentRepo, docker } = build();
    await expect(service.buildAndDeploy('dep-2')).resolves.toMatchObject({ servingMethod: 'CONTAINER' });
    expect(deploymentRepo.activate).toHaveBeenCalledWith(expect.objectContaining({
      deploymentId: 'dep-2', projectId: 'p1', subdomain: 'shop', deploymentCreatedAt: createdAt,
    }));
    expect(docker.promoteContainer).toHaveBeenCalled();
  });
});
