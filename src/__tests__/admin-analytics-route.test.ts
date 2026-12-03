// GET /api/admin/analytics through the real proxy-hit repository, with only Prisma mocked.
const mockSession = { userId: 'admin', email: 'admin@entri.me', role: 'CONTRIBUTOR', mustResetPassword: false };
jest.mock('@/lib/get-session', () => ({ getSession: async () => mockSession }));

// Every query counts how many run at once, so the test can see the most a page load holds open.
let inFlight = 0;
let maxInFlight = 0;
const tracked = <A extends unknown[], T>(answer: (...args: A) => T) =>
  jest.fn(async (...args: A): Promise<T> => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await Promise.resolve();
    inFlight--;
    return answer(...args);
  });
const query = <T,>(value: T) => tracked<unknown[], T>(() => value);

const mockPrisma = {
  user: { count: query(5), findMany: query([]) },
  project: { count: query(3), groupBy: query([]), findMany: query([]) },
  deployment: { count: query(0), findMany: query<unknown[]>([]), groupBy: query([]) },
  proxyHit: {
    count: query(4),
    groupBy: tracked((args: { by: string[] }): unknown[] =>
      args.by[0] === 'device'
        ? [{ device: 'mobile', _count: { id: 2 } }, { device: 'desktop', _count: { id: 5 } }, { device: 'tv', _count: { id: 1 } }]
        : [],
    ),
  },
  projectShowcase: { aggregate: query({ _count: { _all: 0 }, _sum: { viewCount: null } }), count: query(0), findMany: query([]) },
  platformEvent: { groupBy: query([{ event: 'signup', _count: { id: 2 } }]), count: query(1) },
  $queryRaw: tracked<[TemplateStringsArray, ...unknown[]], unknown[]>((strings) => {
    const sql = strings.join('');
    if (sql.includes('proxy_hits')) {
      return [{ date: '2026-11-27', count: 3 }, { date: '2026-12-03', count: 5 }, { date: '2026-11-26', count: 99 }];
    }
    if (sql.includes('p.type')) return [{ type: 'NEXTJS', succeeded: 1, failed: 3 }];
    return [{ p50: null, p95: null, count: 0 }];
  }),
};
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
// Platform settings live in the DB too; mocked so the route never reaches it if it reads them.
jest.mock('@/services/platform-settings/platform-settings.service', () => ({
  platformSettingsService: { get: async () => ({ proxyHitRetentionDays: 30 }) },
}));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/admin/analytics/route';

const NOW = new Date('2026-12-03T10:00:00Z');
const get = (query = '?days=7') => GET(new NextRequest(`http://localhost/api/admin/analytics${query}`));
type CreatedAtWhere = { where?: { createdAt?: { gte: Date } } };
const gteOf = (call: unknown[]) => (call[0] as CreatedAtWhere | undefined)?.where?.createdAt?.gte;

beforeEach(() => {
  mockSession.role = 'CONTRIBUTOR';
  jest.clearAllMocks();
  inFlight = 0;
  maxInFlight = 0;
  jest.useFakeTimers({ now: NOW });
});
afterEach(() => jest.useRealTimers());

it('counts traffic for the range from the day buckets, filling days without hits with 0', async () => {
  const res = await get();
  expect(res.status).toBe(200);
  const { data } = await res.json();

  expect(data.traffic.byDay).toEqual([
    { date: '2026-11-27', count: 3 },
    { date: '2026-11-28', count: 0 },
    { date: '2026-11-29', count: 0 },
    { date: '2026-11-30', count: 0 },
    { date: '2026-12-01', count: 0 },
    { date: '2026-12-02', count: 0 },
    { date: '2026-12-03', count: 5 },
  ]);
  // The range total is the buckets' sum, so a day before the first bucket is not counted.
  expect(data.traffic.totalHits).toBe(8);
  expect(data.traffic.hitsThisWeek).toBe(8);
  expect(data.traffic.deviceBreakdown).toEqual({ mobile: 2, desktop: 5, bot: 0, unknown: 1 });
  expect(data.platformEvents).toEqual({ byEvent: [{ event: 'signup', count: 2 }], thisWeek: 1 });
  expect(data.users).toMatchObject({ total: 5, thisWeek: 5 });
  expect(data.users.byDay).toHaveLength(7);
  expect(data.deployments.byDay).toHaveLength(7);
});

it('takes this week\'s hits from the last 7 buckets, so they never exceed the range total', async () => {
  const { data } = await (await get('?days=14')).json();
  expect(data.traffic.totalHits).toBe(107);
  expect(data.traffic.hitsThisWeek).toBe(8);
});

it('bounds every proxy-hit and platform-event query to the range', async () => {
  await get('?days=30');
  const since = new Date(NOW.getTime() - 30 * 24 * 60 * 60 * 1000);

  // No separate hit counts: the total and this week both come from the day buckets.
  expect(mockPrisma.proxyHit.count).not.toHaveBeenCalled();

  // Devices and top projects start at the first bucket's midnight, the same start as the day buckets and the total.
  const firstBucket = new Date('2026-11-04T00:00:00.000Z');
  const deviceCall = mockPrisma.proxyHit.groupBy.mock.calls.find(([args]) => args.by[0] === 'device')!;
  expect(gteOf(deviceCall)).toEqual(firstBucket);
  const projectCall = mockPrisma.proxyHit.groupBy.mock.calls.find(([args]) => args.by[0] === 'projectId')!;
  expect(gteOf(projectCall)).toEqual(firstBucket);
  expect(gteOf(mockPrisma.platformEvent.groupBy.mock.calls[0])).toEqual(since);

  const hitsQuery = mockPrisma.$queryRaw.mock.calls.find(([strings]) => strings.join('').includes('proxy_hits'))!;
  expect(hitsQuery.slice(1)).toEqual(['2026-11-04', expect.objectContaining({ values: [] })]);
});

it('lists the range\'s latest failures with their reason and each framework\'s finished builds', async () => {
  const failure = {
    id: 'd1', createdAt: '2026-12-02T09:00:00.000Z', buildStep: 'BUILD', failureReason: 'npm ci exited 1',
    project: { id: 'p1', name: 'Shop', user: { email: 'a@b.test' } },
  };
  mockPrisma.deployment.findMany.mockImplementationOnce(async () => []).mockImplementationOnce(async () => [failure]);
  const { data } = await (await get('?days=14')).json();

  expect(data.deployments.recentFailures).toEqual([failure]);
  const failuresCall = mockPrisma.deployment.findMany.mock.calls[1][0] as { where: unknown; take: number };
  expect(failuresCall).toMatchObject({
    where: { status: 'FAILED', createdAt: { gte: new Date(NOW.getTime() - 14 * 24 * 60 * 60 * 1000) } },
    take: 10,
  });
  expect(data.deployments.outcomesByType).toEqual([{ type: 'NEXTJS', succeeded: 1, failed: 3 }]);
});

it('keeps user, project, deploy and showcase totals all-time', async () => {
  await get();
  expect(mockPrisma.user.count).toHaveBeenCalledWith();
  expect(mockPrisma.project.count).toHaveBeenCalledWith();
  expect(mockPrisma.deployment.count).toHaveBeenCalledWith();
  expect(mockPrisma.projectShowcase.aggregate).toHaveBeenCalledTimes(1);
});

it('never has more than five queries in flight at once', async () => {
  await get('?days=90');
  expect(maxInFlight).toBeGreaterThan(1);
  expect(maxInFlight).toBeLessThanOrEqual(5);
});

it('answers 403 for anyone but an admin and 400 for an unknown range, querying nothing', async () => {
  expect((await get('?days=365')).status).toBe(400);
  mockSession.role = 'USER';
  expect((await get()).status).toBe(403);
  expect(mockPrisma.user.count).not.toHaveBeenCalled();
  expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
});
