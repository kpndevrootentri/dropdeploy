jest.mock('@/lib/docker-ops', () => ({ dockerOps: {} }));

import { ProjectService } from '@/services/project/project.service';
import type { IProjectRepository } from '@/repositories/project.repository';
import type { IUserRepository } from '@/repositories/user.repository';
import type { IDockerOps } from '@/lib/docker-ops';

function setup(existingType = 'NODEJS', cohortId: string | null = null) {
  const projectRepo = {
    findByUserId: jest.fn().mockResolvedValue([]),
    findById: jest.fn().mockResolvedValue({ id: 'p1', userId: 'u1', type: existingType }),
    create: jest.fn().mockResolvedValue({ id: 'new' }),
    update: jest.fn().mockResolvedValue({}),
  };
  const userRepo = { findById: jest.fn().mockResolvedValue({ id: 'u1', projectQuota: 5 }) };
  const service = new ProjectService(
    projectRepo as unknown as IProjectRepository,
    {} as IDockerOps,
    userRepo as unknown as IUserRepository,
    { cohortForNewProject: jest.fn().mockResolvedValue(cohortId) },
  );
  return { service, projectRepo };
}

const base = { name: 'blog', source: 'GITHUB' as const, githubUrl: 'https://github.com/a/b' };

describe('WordPress projects start private', () => {
  it('creates a WordPress project behind the private-URL gate', async () => {
    const { service, projectRepo } = setup();
    await service.create('u1', { ...base, type: 'WORDPRESS' });
    expect(projectRepo.create).toHaveBeenCalledWith('u1', expect.objectContaining({ isPrivate: true }), 5);
  });

  it('leaves other project types public', async () => {
    const { service, projectRepo } = setup();
    await service.create('u1', { ...base, type: 'NODEJS' });
    expect(projectRepo.create).toHaveBeenCalledWith('u1', expect.objectContaining({ isPrivate: false }), 5);
  });

  it("stamps the student's batch on the new project", async () => {
    const { service, projectRepo } = setup('NODEJS', 'c1');
    await service.create('u1', { ...base, type: 'NODEJS' });
    expect(projectRepo.create).toHaveBeenCalledWith('u1', expect.objectContaining({ cohortId: 'c1' }), 5);
  });

  it('reports a full quota when the repository refuses the insert', async () => {
    const { service, projectRepo } = setup();
    projectRepo.create.mockResolvedValue(null);
    await expect(service.create('u1', { ...base, type: 'NODEJS' })).rejects.toThrow('project limit of 5');
  });

  it('makes a project private when its type changes to WordPress', async () => {
    const { service, projectRepo } = setup('NODEJS');
    await service.update('p1', 'u1', { type: 'WORDPRESS' });
    expect(projectRepo.update).toHaveBeenCalledWith('p1', { type: 'WORDPRESS', isPrivate: true });
  });

  it('lets an installed WordPress site be made public', async () => {
    const { service, projectRepo } = setup('WORDPRESS');
    await service.update('p1', 'u1', { type: 'WORDPRESS', isPrivate: false });
    expect(projectRepo.update).toHaveBeenCalledWith('p1', { type: 'WORDPRESS', isPrivate: false });
  });
});

describe('one-click WordPress sites', () => {
  it('start private like any WordPress site', async () => {
    const { service, projectRepo } = setup();
    await service.create('u1', { name: 'my-blog', source: 'TEMPLATE', type: 'WORDPRESS' });
    expect(projectRepo.create).toHaveBeenCalledWith('u1', expect.objectContaining({ source: 'TEMPLATE', isPrivate: true }), 5);
  });

  it('refuse another framework, since they run the shared WordPress image', async () => {
    const { service, projectRepo } = setup('WORDPRESS');
    projectRepo.findById.mockResolvedValue({ id: 'p1', userId: 'u1', type: 'WORDPRESS', source: 'TEMPLATE' });
    await expect(service.update('p1', 'u1', { type: 'NEXTJS' })).rejects.toThrow(/stays WordPress/);
    await expect(service.update('p1', 'u1', { type: 'WORDPRESS', name: 'renamed' })).resolves.toBeDefined();
    expect(projectRepo.update).toHaveBeenCalledTimes(1);
  });
});
