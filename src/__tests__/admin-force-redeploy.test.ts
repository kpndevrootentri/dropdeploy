const mockCreateAdminDeployment = jest.fn();
jest.mock('@/lib/docker-ops', () => ({ dockerOps: {}, containerNameFor: jest.fn() }));
jest.mock('@/services/deployment', () => ({ deploymentService: { createAdminDeployment: mockCreateAdminDeployment } }));
// The real module reads env config on import; only its bcrypt cost is needed here.
jest.mock('@/services/auth/auth.service', () => ({ SALT_ROUNDS: 4 }));
// redeployAll's in-flight deploys: none.
jest.mock('@/lib/prisma', () => ({ prisma: { deployment: { findMany: async () => [] } } }));

import { AdminService } from '@/services/admin/admin.service';
import { ValidationError } from '@/lib/errors';
import type { IUserRepository } from '@/repositories/user.repository';
import type { IProjectRepository } from '@/repositories/project.repository';
import type { IDockerOps } from '@/lib/docker-ops';
import type { IDeploymentRepository } from '@/repositories/deployment.repository';
import type { IAdminActionRepository } from '@/repositories/admin-action.repository';

function setup(project: { source: string; githubUrl: string | null }) {
  const adminActions = { create: jest.fn(async () => ({})) };
  const service = new AdminService(
    { findById: jest.fn(async () => ({ id: 'admin', email: 'admin@entri.me' })) } as unknown as IUserRepository,
    { findById: jest.fn(async () => ({ id: 'p1', name: 'site', slug: 'site', userId: 'owner', ...project })) } as unknown as IProjectRepository,
    {} as IDockerOps,
    {} as IDeploymentRepository,
    adminActions as unknown as IAdminActionRepository,
  );
  return { service, adminActions };
}

describe('AdminService.forceRedeploy', () => {
  beforeEach(() => mockCreateAdminDeployment.mockReset());

  it.each([
    ['an upload', { source: 'UPLOAD', githubUrl: null }, 'Upload — nothing to pull'],
    ['a repository project with no URL', { source: 'GITHUB', githubUrl: null }, 'No repository URL'],
  ])('refuses %s, which would only fail again', async (_label, project, message) => {
    const { service, adminActions } = setup(project);
    const result = service.forceRedeploy('p1', 'admin');
    await expect(result).rejects.toBeInstanceOf(ValidationError);
    await expect(result).rejects.toThrow(message);
    expect(mockCreateAdminDeployment).not.toHaveBeenCalled();
    expect(adminActions.create).not.toHaveBeenCalled();
  });

  it('queues an admin deployment and records who asked', async () => {
    const { service, adminActions } = setup({ source: 'GITHUB', githubUrl: 'https://github.com/a/b' });
    await service.forceRedeploy('p1', 'admin');
    expect(mockCreateAdminDeployment).toHaveBeenCalledWith('p1');
    expect(adminActions.create).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PROJECT_REDEPLOYED', actorId: 'admin', targetId: 'p1' }),
    );
  });
});

describe('AdminService.redeployAll', () => {
  it('rebuilds a project whose newest deploy failed while an older one is live, and skips one that never went live', async () => {
    const base = { type: 'STATIC', source: 'GITHUB', githubUrl: 'https://github.com/a/b', userId: 'owner', stoppedAt: null, user: { email: 'dev@entri.me', suspendedAt: null } };
    const failed = [{ id: 'd2', status: 'FAILED' }];
    const findAll = jest.fn(async () => [
      { ...base, id: 'still-live', name: 'still-live', deployments: failed, liveDeployment: { id: 'd1', status: 'DEPLOYED' } },
      { ...base, id: 'never-live', name: 'never-live', deployments: failed, liveDeployment: null },
    ]);
    const service = new AdminService(
      {} as IUserRepository,
      { findAll } as unknown as IProjectRepository,
      {} as IDockerOps,
      {} as IDeploymentRepository,
      {} as IAdminActionRepository,
    );
    const { eligible, skipped } = await service.redeployAll({}, true);
    expect(eligible.map((p) => p.id)).toEqual(['still-live']);
    expect(skipped).toEqual([{ id: 'never-live', name: 'never-live', reason: 'Never went live' }]);
  });
});
