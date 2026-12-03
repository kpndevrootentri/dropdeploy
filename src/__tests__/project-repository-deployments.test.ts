const mockFindUnique = jest.fn().mockResolvedValue(null);
const mockFindMany = jest.fn().mockResolvedValue([]);
const mockDeploymentFindFirst = jest.fn().mockResolvedValue(null);
const mockDeploymentFindMany = jest.fn().mockResolvedValue([]);

jest.mock('@/lib/prisma', () => ({
  prisma: {
    project: { findUnique: (args: unknown) => mockFindUnique(args), findMany: (args: unknown) => mockFindMany(args) },
    deployment: { findFirst: (args: unknown) => mockDeploymentFindFirst(args), findMany: (args: unknown) => mockDeploymentFindMany(args) },
  },
}));

import { projectRepository } from '@/repositories/project.repository';
import { cohortRepository } from '@/repositories/cohort.repository';

type DeploymentsArg = { include: { deployments: { select?: Record<string, boolean> } } };
const deploymentsSelect = (fn: jest.Mock): Record<string, boolean> | undefined =>
  (fn.mock.calls[0][0] as DeploymentsArg).include.deployments.select;
type LiveArg = { where: Record<string, unknown>; select: Record<string, boolean> };
const liveArg = (fn: jest.Mock): LiveArg => fn.mock.calls[0][0] as LiveArg;

// The proxy serves the DEPLOYED deployment holding the project's slug as subdomain.
const LIVE = { status: 'DEPLOYED', subdomain: { not: null } };

beforeEach(() => jest.clearAllMocks());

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

describe('the live deployment', () => {
  const failed = { id: 'd2', projectId: 'p1', status: 'FAILED', subdomain: null };
  const live = { id: 'd1', projectId: 'p1', status: 'DEPLOYED', subdomain: 'shop' };

  it('findByUserId adds each project its live deployment, or null, without the build log', async () => {
    mockFindMany.mockResolvedValueOnce([{ id: 'p1', deployments: [failed] }, { id: 'p2', deployments: [] }]);
    mockDeploymentFindMany.mockResolvedValueOnce([live]);
    const projects = await projectRepository.findByUserId('u1');
    expect(projects).toEqual([
      { id: 'p1', deployments: [failed], liveDeployment: live },
      { id: 'p2', deployments: [], liveDeployment: null },
    ]);
    const { where, select } = liveArg(mockDeploymentFindMany);
    expect(where).toEqual({ ...LIVE, project: { userId: 'u1' } });
    expect(select).toMatchObject({ id: true, projectId: true, containerPort: true });
    expect(select).not.toHaveProperty('buildLog');
  });

  it('findByIdWithDeployments adds the live deployment even when it is older than the ones listed', async () => {
    mockFindUnique.mockResolvedValueOnce({ id: 'p1', deployments: [failed] });
    mockDeploymentFindFirst.mockResolvedValueOnce(live);
    expect(await projectRepository.findByIdWithDeployments('p1')).toEqual({ id: 'p1', deployments: [failed], liveDeployment: live });
    const { where, select } = liveArg(mockDeploymentFindFirst);
    expect(where).toEqual({ ...LIVE, projectId: 'p1' });
    expect(select).not.toHaveProperty('buildLog');
  });

  it('findByIdWithDeployments returns null for a missing project', async () => {
    mockDeploymentFindFirst.mockResolvedValueOnce(null);
    expect(await projectRepository.findByIdWithDeployments('gone')).toBeNull();
  });

  it("listProjects gives a batch's projects their live deployment, or null", async () => {
    mockFindMany.mockResolvedValueOnce([{ id: 'p1', deployments: [failed] }, { id: 'p2', deployments: [] }]);
    mockDeploymentFindMany.mockResolvedValueOnce([{ ...live, containerPort: 4001 }]);
    const rows = await cohortRepository.listProjects('c1');
    expect(rows.map((r) => r.liveDeployment)).toEqual([{ ...live, containerPort: 4001 }, null]);
    const { where, select } = liveArg(mockDeploymentFindMany);
    expect(where).toEqual({ ...LIVE, project: { cohortId: 'c1' } });
    expect(select).not.toHaveProperty('buildLog');
  });
});
