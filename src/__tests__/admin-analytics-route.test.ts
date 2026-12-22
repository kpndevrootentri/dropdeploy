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

let mockProjects: unknown[] = [];
let mockDown: unknown[] = [];
const mockPrisma = {
  user: { count: query(5), findMany: query([]) },
  project: {
    count: query(3),
    groupBy: query([]),
    // Name lookups by id answer from mockProjects; the down-now list from mockDown.
    findMany: tracked((args: { where?: { id?: unknown; unhealthySince?: unknown } }): unknown[] =>
      args.where?.id ? mockProjects : args.where?.unhealthySince ? mockDown : []),
  },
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
  $queryRaw: tracked<[TemplateStringsArray, ...unknown[]], unknown[]>((strings) => {
    const sql = strings.join('');
    if (sql.includes('visitor_hash')) {
      return [{ date: '2026-12-02', visitors: 1, sessions: 1, views: 20, bots: 4 }, { date: '2026-12-03', visitors: 6, sessions: 8, views: 30, bots: 6 }];
    }
    if (sql.includes("h.device = 'bot'")) return [{ id: 'p1', name: 'Shop', slug: 'shop', count: 9 }];
    if (sql.includes("'countries'")) return [{ kind: 'countries', key: 'IN', count: 4 }, { kind: 'channels', key: 'search', count: 3 }];
    if (sql.includes('pg_total_relation_size')) return [{ bytes: 2048 }];
    if (sql.includes('"signedUp"')) return [{ signedUp: 4, createdProject: 3, wentLive: 2, gotTraffic: 1 }];
    if (sql.includes('COUNT(DISTINCT')) return [{ count: 2 }];
    if (sql.includes('AS host')) return [{ host: null, count: 6 }, { host: 'search.test', count: 2 }];
    if (sql.includes('h.path')) return [{ name: 'Shop', slug: 'shop', path: '/', count: 4 }];
    if (sql.includes('u.email')) return [{ id: 'p1', name: 'Shop', email: 'a@b.test', views: 10, errors: 2, p95Ms: 950 }];
    if (sql.includes('status >= 500')) return [{ views: 40, errors: 2, p95Ms: 300 }];
    if (sql.includes('to_char')) {
      return [{ date: '2026-11-27', count: 3 }, { date: '2026-12-03', count: 5 }, { date: '2026-11-26', count: 99 }];
    }
    if (sql.includes('p.type')) return [{ type: 'NEXTJS', succeeded: 1, failed: 3 }];
    return [{ p50: null, p95: null, count: 0 }];
  }),
};
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/proxy-hits', () => ({ droppedProxyHits: () => 7 }));
// Platform settings live in the DB too; mocked so the route never reaches it if it reads them.
jest.mock('@/services/platform-settings/platform-settings.service', () => ({
  platformSettingsService: { get: async () => ({ proxyHitRetentionDays: 30 }) },
}));

const mockConfig = { BASE_DOMAIN: 'app.test', SITE_BANDWIDTH_GB_PER_DAY: 0 };
jest.mock('@/lib/config', () => ({ getConfig: () => mockConfig }));
const mockBandwidthToday = jest.fn<Promise<{ projectId: string; bytes: number }[]>, []>();
jest.mock('@/lib/site-bandwidth', () => ({
  bandwidthToday: () => mockBandwidthToday(),
  limitBytes: () => mockConfig.SITE_BANDWIDTH_GB_PER_DAY * 1024 ** 3,
}));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/admin/analytics/route';

const NOW = new Date('2026-12-03T10:00:00Z');
const get = (query = '?days=7') => GET(new NextRequest(`http://localhost/api/admin/analytics${query}`));
type CreatedAtWhere = { where?: { createdAt?: { gte: Date } } };
const gteOf = (call: unknown[]) => (call[0] as CreatedAtWhere | undefined)?.where?.createdAt?.gte;

beforeEach(() => {
  mockSession.role = 'CONTRIBUTOR';
  mockConfig.SITE_BANDWIDTH_GB_PER_DAY = 0;
  mockProjects = [];
  mockDown = [];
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
  expect(data.activation).toEqual({ funnel: { signedUp: 4, createdProject: 3, wentLive: 2, gotTraffic: 1 }, activeUsers: 2 });
  expect(data.users).toMatchObject({ total: 5, thisWeek: 5 });
  expect(data.users.byDay).toHaveLength(7);
  expect(data.deployments.byDay).toHaveLength(7);
});

it('takes this week\'s hits from the last 7 buckets, so they never exceed the range total', async () => {
  const { data } = await (await get('?days=14')).json();
  expect(data.traffic.totalHits).toBe(107);
  expect(data.traffic.hitsThisWeek).toBe(8);
});

it('bounds every proxy-hit query to the range', async () => {
  await get('?days=30');

  // The total and this week come from the day buckets; the range before reaches past the
  // 30-day retention, so it is not counted either.
  expect(mockPrisma.proxyHit.count).not.toHaveBeenCalled();

  // Devices and top projects start at the first bucket's midnight, the same start as the day buckets and the total.
  const firstBucket = new Date('2026-11-04T00:00:00.000Z');
  const deviceCall = mockPrisma.proxyHit.groupBy.mock.calls.find(([args]) => args.by[0] === 'device')!;
  expect(gteOf(deviceCall)).toEqual(firstBucket);
  const projectCall = mockPrisma.proxyHit.groupBy.mock.calls.find(([args]) => args.by[0] === 'projectId')!;
  expect(gteOf(projectCall)).toEqual(firstBucket);

  const hitsQuery = mockPrisma.$queryRaw.mock.calls.find(([strings]) => strings.join('').includes('to_char'))!;
  expect(hitsQuery.slice(1)).toEqual([
    '2026-11-04', expect.objectContaining({ values: [] }), expect.objectContaining({ values: [499, 502, 504] }),
  ]);
  // Loads the app never answered (502/504) or the visitor left (499) feed site health, not visits.
  const visits = { OR: [{ status: null }, { status: { notIn: [499, 502, 504] } }] };
  expect(deviceCall[0]).toMatchObject({ where: visits });
  expect(projectCall[0]).toMatchObject({ where: visits });
  const funnelQuery = mockPrisma.$queryRaw.mock.calls.find(([strings]) => strings.join('').includes('"signedUp"'))!;
  expect(funnelQuery).toContainEqual(expect.objectContaining({ values: [499, 502, 504] }));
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

it('counts the range before this one for each stat card, and hits only while it is inside the retention', async () => {
  const { data } = await (await get('?days=14')).json();
  const since = new Date(NOW.getTime() - 14 * 24 * 60 * 60 * 1000);
  const prevSince = new Date(since.getTime() - 14 * 24 * 60 * 60 * 1000);
  const previousWindow = { where: { createdAt: { gte: prevSince, lt: since } } };
  expect(mockPrisma.user.count).toHaveBeenCalledWith(previousWindow);
  expect(mockPrisma.project.count).toHaveBeenCalledWith(previousWindow);
  expect(mockPrisma.deployment.count).toHaveBeenCalledWith(previousWindow);
  // Hits start 14 days before the first bucket's midnight and run as long as this range does
  // (13 days and 10 hours, to now), so flat traffic reads as no change.
  expect(mockPrisma.proxyHit.count).toHaveBeenCalledWith({
    where: {
      createdAt: { gte: new Date('2026-11-06T00:00:00.000Z'), lt: since },
      type: 'view',
      OR: [{ status: null }, { status: { notIn: [499, 502, 504] } }],
    },
  });
  expect(since.getTime() - new Date('2026-11-06T00:00:00.000Z').getTime())
    .toBe(NOW.getTime() - new Date('2026-11-20T00:00:00.000Z').getTime());
  expect(data.traffic.previous).toBe(4);
  expect(data.users).toMatchObject({ inRange: 0, previous: 5 });

  expect((await (await get('?days=30')).json()).data.traffic.previous).toBeNull();
});

it('passes on top referrers and pages for the range, and skips bandwidth while the cap is off', async () => {
  const { data } = await (await get()).json();
  expect(data.traffic.topReferrers).toEqual([{ host: null, count: 6 }, { host: 'search.test', count: 2 }]);
  expect(data.traffic.topPages).toEqual([{ name: 'Shop', slug: 'shop', path: '/', count: 4 }]);
  const referrerQuery = mockPrisma.$queryRaw.mock.calls.find(([strings]) => strings.join('').includes('AS host'))!;
  expect(referrerQuery.slice(1)).toEqual(['2026-11-27', expect.objectContaining({ values: [499, 502, 504] }), 'app.test']);
  expect(data.traffic.bandwidthToday).toBeNull();
  expect(mockBandwidthToday).not.toHaveBeenCalled();
});

it('names each site in today\'s bandwidth, and still answers when Redis does not', async () => {
  mockConfig.SITE_BANDWIDTH_GB_PER_DAY = 2;
  mockBandwidthToday.mockResolvedValueOnce([{ projectId: 'p1', bytes: 1024 }, { projectId: 'gone', bytes: 10 }]);
  mockProjects = [{ id: 'p1', name: 'Shop', slug: 'shop' }];
  const { data } = await (await get()).json();
  expect(data.traffic.bandwidthToday).toEqual({
    capBytes: 2 * 1024 ** 3,
    sites: [{ name: 'Shop', slug: 'shop', bytes: 1024 }, { name: '(deleted)', slug: '', bytes: 10 }],
  });

  mockBandwidthToday.mockRejectedValueOnce(new Error('ECONNREFUSED'));
  const res = await get();
  expect(res.status).toBe(200);
  expect((await res.json()).data.traffic.bandwidthToday).toEqual({ capBytes: 2 * 1024 ** 3, sites: null });
});

it('reports site health for the range, the worst sites with their owner, and the sites down now', async () => {
  const down = { id: 'p2', name: 'Blog', unhealthySince: '2026-12-03T09:00:00.000Z', healthReason: 'Not answering', user: { email: 'c@d.test' } };
  mockDown = [down];
  const { data } = await (await get()).json();
  expect(data.health).toEqual({
    overall: { views: 40, errors: 2, p95Ms: 300 },
    sites: [{ id: 'p1', name: 'Shop', user: { email: 'a@b.test' }, views: 10, errors: 2, p95Ms: 950 }],
    // The count comes from its own query, so it can run past the 20 the list shows.
    downCount: 3,
    downNow: [down],
  });
  expect(mockPrisma.project.count).toHaveBeenCalledWith({ where: { unhealthySince: { not: null } } });
  const healthQuery = mockPrisma.$queryRaw.mock.calls.find(([strings]) => strings.join('').includes('u.email'))!;
  expect(healthQuery.slice(1)).toEqual(['2026-11-27']);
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

it('reports visitors, bots, countries, channels and the hit pipeline across all sites', async () => {
  const { data } = await (await get()).json();
  expect(data.visitors.byDay).toHaveLength(7);
  expect(data.visitors.byDay[0]).toEqual({ date: '2026-11-27', visitors: 0, sessions: 0 });
  expect(data.visitors.byDay[6]).toEqual({ date: '2026-12-03', visitors: 6, sessions: 8 });
  expect(data.visitors).toMatchObject({
    views: 50,
    bots: 10,
    botSites: [{ id: 'p1', name: 'Shop', slug: 'shop', count: 9 }],
    countries: [{ key: 'IN', count: 4 }],
    channels: [{ key: 'search', count: 3 }],
  });
  // The pipeline always covers 14 days, whatever the range, and counts every row.
  const { rowsByDay, tableBytes, droppedSinceStart } = data.visitors.pipeline;
  expect(rowsByDay).toHaveLength(14);
  expect(rowsByDay[0]).toEqual({ date: '2026-11-20', count: 0 });
  expect(rowsByDay.find((d: { date: string }) => d.date === '2026-11-26').count).toBe(99);
  expect({ tableBytes, droppedSinceStart }).toEqual({ tableBytes: 2048, droppedSinceStart: 7 });
  // Bound only to the first day: no visits filter, so failed loads and bots count as rows too.
  const rowsQuery = mockPrisma.$queryRaw.mock.calls.find((call) => call.length === 2 && /to_char[^]*FROM proxy_hits WHERE created_at >= $/.test(call[0][0]))!;
  expect(rowsQuery.slice(1)).toEqual(['2026-11-20']);

  // Only human page views count as a site getting visits.
  const funnelSql = mockPrisma.$queryRaw.mock.calls.find(([strings]) => strings.join('').includes('"signedUp"'))![0].join('');
  expect(funnelSql).toContain("h.type = 'view' AND h.device IS DISTINCT FROM 'bot'");
  // Bots are left out of visitors, countries and channels; the range starts at the first bucket.
  const visitorsQuery = mockPrisma.$queryRaw.mock.calls.find(([strings]) => strings.join('').includes('visitor_hash'))!;
  expect(visitorsQuery[0].join('')).toContain("device IS DISTINCT FROM 'bot'");
  expect(visitorsQuery[1]).toEqual(expect.objectContaining({ values: ['2026-11-27', 499, 502, 504] }));
});
