jest.mock('@/lib/docker-ops', () => ({ dockerOps: {}, containerNameFor: (slug: string) => `dropdeploy-${slug}` }));
jest.mock('@/services/deployment', () => ({ deploymentService: {} }));
// The real module reads env config on import; only its bcrypt cost is needed here.
jest.mock('@/services/auth/auth.service', () => ({ SALT_ROUNDS: 4 }));
const mockCountUsers = jest.fn();
const mockTx = { $executeRaw: jest.fn(), user: { count: mockCountUsers, findUnique: jest.fn() } };
jest.mock('@/lib/prisma', () => ({
  prisma: { $transaction: (fn: (tx: typeof mockTx) => unknown) => fn(mockTx) },
}));

import { AdminService } from '@/services/admin/admin.service';
import type { IUserRepository } from '@/repositories/user.repository';
import type { IProjectRepository } from '@/repositories/project.repository';
import type { IDockerOps } from '@/lib/docker-ops';
import type { IDeploymentRepository } from '@/repositories/deployment.repository';
import type { IAdminActionRepository } from '@/repositories/admin-action.repository';

function setup(role: 'USER' | 'CONTRIBUTOR', projects: object[] = []) {
  const target = { id: 'u1', email: 'dev@entri.me', role, suspendedAt: null };
  mockTx.user.findUnique.mockResolvedValue({ role });
  const userRepo = {
    findById: jest.fn(async (id: string) => (id === 'u1' ? target : { id, email: 'admin@entri.me' })),
    setSuspended: jest.fn(async () => ({ ...target, suspendedAt: new Date() })),
    revokeSessions: jest.fn(async () => undefined),
  };
  const adminActions = { create: jest.fn(async () => ({})) };
  const calls: string[] = [];
  const projectRepo = {
    findByUserId: jest.fn(async () => projects),
    setStoppedAt: jest.fn(async (id: string) => { calls.push(`mark ${id}`); }),
  };
  const docker = { stopContainer: jest.fn(async (name: string) => { calls.push(`stop ${name}`); }) };
  const service = new AdminService(
    userRepo as unknown as IUserRepository,
    projectRepo as unknown as IProjectRepository,
    docker as unknown as IDockerOps,
    {} as IDeploymentRepository,
    adminActions as unknown as IAdminActionRepository,
  );
  return { service, userRepo, adminActions, projectRepo, docker, calls };
}

describe('AdminService.setUserSuspended', () => {
  beforeEach(() => mockCountUsers.mockReset());

  it('suspends a user and records who did it', async () => {
    const { service, userRepo, adminActions } = setup('USER');
    await service.setUserSuspended('u1', true, 'admin');
    expect(userRepo.setSuspended).toHaveBeenCalledWith('u1', true, mockTx);
    expect(adminActions.create).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'USER_SUSPENDED', actorEmail: 'admin@entri.me', targetLabel: 'dev@entri.me' }),
    );
  });

  it("stops the user's running sites: all marked before any container stop, a Docker failure only logged", async () => {
    const { service, projectRepo, docker, adminActions, calls } = setup('USER', [
      { id: 'p1', name: 'Shop', slug: 'shop', stoppedAt: null },
      { id: 'p2', name: 'Blog', slug: 'blog', stoppedAt: null }, // static: stopping its missing container is a no-op
      { id: 'p3', name: 'Old', slug: 'old', stoppedAt: new Date() },
    ]);
    docker.stopContainer.mockImplementationOnce(async (name: string) => {
      calls.push(`stop ${name}`);
      throw new Error('daemon unavailable');
    });
    await service.setUserSuspended('u1', true, 'admin');
    expect(calls).toEqual(['mark p1', 'mark p2', 'stop dropdeploy-shop', 'stop dropdeploy-blog']);
    expect(projectRepo.setStoppedAt).toHaveBeenCalledWith('p1', expect.any(Date));
    expect(adminActions.create).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PROJECT_STOPPED', targetId: 'p1', meta: { slug: 'shop', reason: 'USER_SUSPENDED' } }),
    );
    expect(adminActions.create).toHaveBeenCalledWith(expect.objectContaining({ action: 'PROJECT_STOPPED', targetId: 'p2' }));
    expect(adminActions.create).not.toHaveBeenCalledWith(expect.objectContaining({ targetId: 'p3' }));
  });

  it('reinstating leaves the sites stopped', async () => {
    const { service, projectRepo, docker } = setup('USER', [{ id: 'p1', name: 'Shop', slug: 'shop', stoppedAt: new Date() }]);
    await service.setUserSuspended('u1', false, 'admin');
    expect(projectRepo.findByUserId).not.toHaveBeenCalled();
    expect(docker.stopContainer).not.toHaveBeenCalled();
  });

  it('refuses to let an admin suspend themselves', async () => {
    const { service, userRepo } = setup('CONTRIBUTOR');
    await expect(service.setUserSuspended('u1', true, 'u1')).rejects.toThrow(/your own account/);
    expect(userRepo.setSuspended).not.toHaveBeenCalled();
  });

  it('refuses to suspend the last active contributor', async () => {
    const { service, userRepo } = setup('CONTRIBUTOR');
    mockCountUsers.mockResolvedValue(0);
    await expect(service.setUserSuspended('u1', true, 'admin')).rejects.toThrow(/last active CONTRIBUTOR/);
    expect(mockCountUsers).toHaveBeenCalledWith({
      where: { role: 'CONTRIBUTOR', suspendedAt: null, id: { not: 'u1' } },
    });
    expect(userRepo.setSuspended).not.toHaveBeenCalled();
  });
});

describe('AdminService.signOutEverywhere', () => {
  it('revokes the sessions and records the action', async () => {
    const { service, userRepo, adminActions } = setup('USER');
    await service.signOutEverywhere('u1', 'admin');
    expect(userRepo.revokeSessions).toHaveBeenCalledWith('u1');
    expect(adminActions.create).toHaveBeenCalledWith(expect.objectContaining({ action: 'USER_SIGNED_OUT' }));
  });
});
