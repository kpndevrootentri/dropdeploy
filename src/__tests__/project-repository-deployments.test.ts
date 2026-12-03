const mockFindUnique = jest.fn().mockResolvedValue(null);
const mockFindMany = jest.fn().mockResolvedValue([]);

jest.mock('@/lib/prisma', () => ({
  prisma: { project: { findUnique: (args: unknown) => mockFindUnique(args), findMany: (args: unknown) => mockFindMany(args) } },
}));

import { projectRepository } from '@/repositories/project.repository';

type DeploymentsArg = { include: { deployments: { select?: Record<string, boolean> } } };
const deploymentsSelect = (fn: jest.Mock): Record<string, boolean> | undefined =>
  (fn.mock.calls[0][0] as DeploymentsArg).include.deployments.select;

describe('project queries polled by the dashboard', () => {
  it('findByIdWithDeployments selects deployments without the build log', async () => {
    await projectRepository.findByIdWithDeployments('p1');
    const select = deploymentsSelect(mockFindUnique);
    expect(select).toMatchObject({ id: true, status: true, subdomain: true, createdAt: true });
    expect(select).not.toHaveProperty('buildLog');
  });

  it('findByUserId selects deployments without the build log', async () => {
    await projectRepository.findByUserId('u1');
    const select = deploymentsSelect(mockFindMany);
    expect(select).toMatchObject({ id: true, status: true, subdomain: true, createdAt: true });
    expect(select).not.toHaveProperty('buildLog');
  });
});
