// GET /api/projects/:id/analytics through the real proxy-hit repository, with Prisma and the ownership check mocked.
import { NotFoundError } from '@/lib/errors';

jest.mock('@/lib/get-session', () => ({ getSession: async () => ({ userId: 'u1', email: 'u1@entri.me', role: 'USER' }) }));
const mockGetById = jest.fn<Promise<unknown>, [string, string]>(async () => ({ id: 'p1', analytics: 'full' }));
jest.mock('@/services/project', () => ({ projectService: { getById: (id: string, userId: string) => mockGetById(id, userId) } }));

type Raw = [TemplateStringsArray, ...unknown[]];
/** The SQL text of a raw query call, with nested fragments flattened. */
const sqlOf = ([strings, ...values]: Raw): string =>
  strings.reduce((sql, s, i) => sql + s + (i < values.length ? String((values[i] as { sql?: string })?.sql ?? '?') : ''), '');

const summary = (views: number) => ({ views, visitors: views - 1, sessions: 4, sessionViews: views, bounces: 1 });
const mockPrisma = {
  deployment: {
    count: jest.fn(async () => 0),
    findFirst: jest.fn(async () => null),
    findMany: jest.fn(async () => []),
  },
  proxyHit: { count: jest.fn(), findMany: jest.fn() },
  $queryRaw: jest.fn(async (...args: Raw): Promise<unknown[]> => {
    const sql = sqlOf(args);
    if (sql.includes('UNION ALL')) {
      return [
        { kind: 'day', key: '2026-11-28', count: 3 },
        { kind: 'day', key: '2026-12-03', count: 5 },
        { kind: 'pages', key: '/', count: 6 },
        { kind: 'referrers', key: 'news.example', count: 2 },
      ];
    }
    if (sql.includes('percentile_cont')) return [{ views: 40, errors: 2, p95Ms: 812 }];
    if (sql.includes('MIN(day)')) return [{ day: '2026-08-01' }];
    if (sql.includes('FROM site_daily_stats')) return [{ date: '2026-11-05', views: 7, visitors: 5, sessions: 3, bounces: 1 }];
    if (sql.includes('USING (project_id, day)')) return [{ date: '2026-12-01', views: 3, visitors: 2, sessions: 2, bounces: 2 }];
    // The range before is the call with an end time.
    return [summary(sql.includes('created_at <') ? 4 : 8)];
  }),
};
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
const mockRetention = { days: 90 };
jest.mock('@/services/platform-settings/platform-settings.service', () => ({
  platformSettingsService: { get: async () => ({ proxyHitRetentionDays: mockRetention.days }) },
}));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/projects/[id]/analytics/route';

const get = (query = '') =>
  GET(new NextRequest(`http://localhost/api/projects/p1/analytics${query}`), { params: Promise.resolve({ id: 'p1' }) });

beforeEach(() => {
  jest.clearAllMocks();
  mockRetention.days = 90;
  jest.useFakeTimers({ now: new Date('2026-12-03T10:00:00Z') });
});
afterEach(() => jest.useRealTimers());

it('answers 7 days by default: stats against the 7 before, views per day, lists and site health', async () => {
  const res = await get();
  expect(res.status).toBe(200);
  const { data } = await res.json();
  const v = data.visitors;

  expect(v).toMatchObject({ mode: 'full', days: 7, retentionDays: 90 });
  expect(v.summary).toEqual({ visitors: 7, views: 8, sessions: 4, pagesPerSession: 2, bounceRate: 0.25 });
  expect(v.previous).toEqual({ visitors: 3, views: 4, sessions: 4, pagesPerSession: 1, bounceRate: 0.25 });
  expect(v.viewsByDay).toHaveLength(7);
  expect(v.viewsByDay[0]).toEqual({ date: '2026-11-27', count: 0 });
  expect(v.viewsByDay[1]).toEqual({ date: '2026-11-28', count: 3 });
  expect(v.viewsByDay[6]).toEqual({ date: '2026-12-03', count: 5 });
  expect(v.breakdowns).toEqual({ pages: [{ key: '/', count: 6 }], referrers: [{ key: 'news.example', count: 2 }] });
  expect(v.health).toEqual({ views: 40, errors: 2, p95Ms: 812, errorRate: 0.05 });

  // This range from its first midnight; the one before as long, ending as far into its last day as now is.
  const calls = mockPrisma.$queryRaw.mock.calls as unknown as Raw[];
  const values = calls.map(([, ...rest]) => rest);
  expect(JSON.stringify(values)).toContain('"2026-11-27"');
  expect(JSON.stringify(values)).toContain('"2026-11-20T00:00:00.000Z"');
  expect(JSON.stringify(values)).toContain('"2026-11-26T10:00:00.000Z"');
  // One project per query, bots and failed loads left out of the traffic numbers.
  for (const call of calls) expect(JSON.stringify(call)).toContain('"p1"');
  expect(calls.filter((c) => sqlOf(c).includes("IS DISTINCT FROM 'bot'"))).toHaveLength(3);
  expect(mockPrisma.proxyHit.findMany).not.toHaveBeenCalled();
});

it('rejects a range it does not offer', async () => {
  expect((await get('?days=400')).status).toBe(400);
  expect((await get('?days=60')).status).toBe(400);
});

it('caps a fixed range past the retention to it, since the daily totals may not reach back', async () => {
  mockRetention.days = 20;
  const { data } = await (await get('?days=30')).json();
  expect(data.visitors.days).toBe(20);
  expect(data.visitors.viewsByDay).toHaveLength(20);
  expect(data.visitors.summary.views).toBe(8);
  const sql = (mockPrisma.$queryRaw.mock.calls as unknown as Raw[]).map(sqlOf).join('\n');
  expect(sql).not.toContain('bounces FROM site_daily_stats');
});

it('reads 180 days past the retention from the daily totals, live for recent days, with lists over the retained days', async () => {
  mockRetention.days = 20;
  const { data } = await (await get('?days=180')).json();
  const v = data.visitors;
  expect(v.days).toBe(180);
  expect(v.viewsByDay).toHaveLength(180);
  expect(v.viewsByDay.find((d: { date: string }) => d.date === '2026-11-05').count).toBe(7);
  expect(v.viewsByDay.find((d: { date: string }) => d.date === '2026-12-01').count).toBe(3);
  expect(v.summary).toEqual({ visitors: 7, views: 10, sessions: 5, pagesPerSession: 2, bounceRate: 0.6 });
  // The range before would reach past what is kept, so there is nothing to compare with.
  expect(v.previous).toBeNull();
  // Totals for the oldest days, whose hits may be partly deleted; hits from 2 days inside the retention on.
  const values = JSON.stringify((mockPrisma.$queryRaw.mock.calls as unknown as Raw[]).map(([, ...rest]) => rest));
  expect(values).toContain('"2026-06-07","2026-11-15"');
  expect(values).toContain('"2026-11-14"');
  expect(v.historyRanges).toEqual([180]);
});

it('returns the times successful deploys in the range went live', async () => {
  mockPrisma.deployment.findMany.mockImplementation((async (args: { where: { completedAt?: unknown } }) =>
    args.where.completedAt ? [{ completedAt: new Date('2026-12-01T08:00:00Z') }] : []) as never);
  const { data } = await (await get()).json();
  expect(data.visitors.deploys).toEqual(['2026-12-01T08:00:00.000Z']);
  expect(mockPrisma.deployment.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { projectId: 'p1', status: 'DEPLOYED', completedAt: { gte: new Date('2026-11-27') } },
  }));
});

it('answers today alone for days=1, and no ratios when there were no sessions', async () => {
  mockPrisma.$queryRaw.mockImplementation(async () => [{ views: 0, visitors: 0, sessions: 0, sessionViews: 0, bounces: 0, errors: 0, p95Ms: null }]);
  const { data } = await (await get('?days=1')).json();
  expect(data.visitors.viewsByDay).toEqual([{ date: '2026-12-03', count: 0 }]);
  expect(data.visitors.summary).toMatchObject({ pagesPerSession: null, bounceRate: null });
  expect(data.visitors.health.errorRate).toBeNull();
});

it('keeps the deploy stats the project page reads', async () => {
  const { success, data } = await (await get()).json();
  expect(success).toBe(true);
  expect(Object.keys(data).sort()).toEqual(
    ['avgBuildMs', 'deploysByDay', 'deploysThisWeek', 'liveSinceMs', 'recentBuildTimes', 'successRate', 'totalDeployments', 'visitors'],
  );
  expect(data.deploysByDay).toHaveLength(14);
});

it('queries nothing for a project the caller cannot see', async () => {
  mockGetById.mockRejectedValueOnce(new NotFoundError('Project'));
  expect((await get()).status).toBe(404);
  expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
});
