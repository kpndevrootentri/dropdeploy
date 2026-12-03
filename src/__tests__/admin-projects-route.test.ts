// GET /api/admin/projects through the real service and repository, with only Prisma mocked.
const mockSession = { userId: 'admin', email: 'admin@entri.me', role: 'CONTRIBUTOR', mustResetPassword: false };
jest.mock('@/lib/get-session', () => ({ getSession: async () => mockSession }));
const mockPrisma = {
  project: {
    findMany: jest.fn<Promise<unknown[]>, [unknown]>(async () => [
      { id: 'p1', name: 'Portfolio', slug: 'portfolio', webhookSecretEnc: 'secret', user: { email: 's1@entri.me' }, deployments: [] },
    ]),
    count: jest.fn<Promise<number>, [unknown]>(async () => 11),
  },
  // The page's live deployments: p1's site serves an older deployment.
  deployment: { findMany: jest.fn<Promise<unknown[]>, [unknown]>(async () => [{ id: 'd1', projectId: 'p1', status: 'DEPLOYED' }]) },
  // The latest-deployment-failed ids.
  $queryRaw: jest.fn<Promise<{ id: string }[]>, [TemplateStringsArray, ...unknown[]]>(async () => [{ id: 'p-failed' }]),
};
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/docker-ops', () => ({ dockerOps: {}, containerNameFor: jest.fn() }));
jest.mock('@/services/deployment', () => ({ deploymentService: {} }));
// The real one reads the env when it loads; nothing here signs or checks a session.
jest.mock('@/services/auth/auth.service', () => ({ SALT_ROUNDS: 4, authService: {} }));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/admin/projects/route';

type FindManyArgs = { where: unknown; orderBy: unknown; skip: number; take: number; include: { deployments: { take: number } } };
const get = (query = '') => GET(new NextRequest(`http://localhost/api/admin/projects${query}`));
const findManyArgs = (): FindManyArgs => mockPrisma.project.findMany.mock.calls[0][0] as FindManyArgs;

beforeEach(() => {
  mockSession.role = 'CONTRIBUTOR';
  jest.clearAllMocks();
});

it('answers one page of public projects, newest first, with the failed count in meta', async () => {
  const res = await get('?page=2&pageSize=10');
  expect(res.status).toBe(200);
  const { data } = await res.json();
  expect(data).toEqual({
    items: [{ id: 'p1', name: 'Portfolio', slug: 'portfolio', user: { email: 's1@entri.me' }, deployments: [], liveDeployment: { id: 'd1', projectId: 'p1', status: 'DEPLOYED' } }],
    total: 11, page: 2, pageSize: 10, pageCount: 2, meta: { failedCount: 1 },
  });
  const args = findManyArgs();
  expect(args).toMatchObject({ where: {}, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: 10, take: 10 });
  expect(args.include.deployments.take).toBe(1);
  expect(mockPrisma.project.count).toHaveBeenCalledWith({ where: {} });
  // Live deployments are read for the rows on this page only.
  expect(mockPrisma.deployment.findMany.mock.calls[0][0]).toMatchObject({ where: { status: 'DEPLOYED', subdomain: { not: null }, projectId: { in: ['p1'] } } });
  // The failed count still comes from the one failed-ids query, though no filter uses it.
  expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
});

it('searches name, slug and owner email, ignoring case', async () => {
  await get('?q=%20Port%20');
  const insensitive = { contains: 'Port', mode: 'insensitive' };
  const where = { OR: [{ name: insensitive }, { slug: insensitive }, { user: { email: insensitive } }] };
  expect(findManyArgs()).toMatchObject({ where, skip: 0, take: 25 });
  expect(mockPrisma.project.count).toHaveBeenCalledWith({ where });
});

it('keeps only projects whose latest deployment failed for ?status=failed, reading the failed ids once', async () => {
  const { data } = await (await get('?status=failed')).json();
  expect(findManyArgs().where).toEqual({ id: { in: ['p-failed'] } });
  expect(mockPrisma.project.count).toHaveBeenCalledWith({ where: { id: { in: ['p-failed'] } } });
  // The filter and meta.failedCount share one answer, so they cannot disagree.
  expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
  expect(data.meta).toEqual({ failedCount: 1 });
  const sql = mockPrisma.$queryRaw.mock.calls[0][0].join('?');
  expect(sql).toContain('ORDER BY d.created_at DESC LIMIT 1');
  expect(sql).toContain("latest.status = 'FAILED'");
  expect(mockPrisma.$queryRaw.mock.calls[0]).toHaveLength(1); // nothing interpolated into the SQL
});

it('answers 400 for a bad page and 403 for anyone but an admin, querying nothing', async () => {
  expect((await get('?page=0')).status).toBe(400);
  mockSession.role = 'USER';
  expect((await get()).status).toBe(403);
  expect(mockPrisma.project.findMany).not.toHaveBeenCalled();
  expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
});
