// GET /api/projects/:id/analytics through the real proxy-hit repository, with Prisma and the ownership check mocked.
import { NotFoundError } from '@/lib/errors';

jest.mock('@/lib/get-session', () => ({ getSession: async () => ({ userId: 'u1', email: 'u1@entri.me', role: 'USER' }) }));
const mockGetById = jest.fn<Promise<unknown>, [string, string]>(async () => ({ id: 'p1' }));
jest.mock('@/services/project', () => ({ projectService: { getById: (id: string, userId: string) => mockGetById(id, userId) } }));
const mockPrisma = {
  deployment: {
    count: jest.fn(async () => 0),
    findFirst: jest.fn(async () => null),
    findMany: jest.fn(async () => []),
  },
  proxyHit: {
    count: jest.fn(async () => 9),
    findMany: jest.fn(async () => []),
    groupBy: jest.fn(async () => [
      { device: 'mobile', _count: { _all: 4 } },
      { device: 'desktop', _count: { _all: 3 } },
      { device: null, _count: { _all: 2 } },
    ]),
  },
  $queryRaw: jest.fn<Promise<{ date: string; count: number }[]>, [TemplateStringsArray, ...unknown[]]>(async () => [
    { date: '2026-11-20', count: 2 },
    { date: '2026-12-03', count: 5 },
    // A day outside the 14 slots never adds a bar.
    { date: '2026-11-19', count: 7 },
  ]),
};
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
// Platform settings live in the DB too; mocked so the route never reaches it if it reads them.
jest.mock('@/services/platform-settings/platform-settings.service', () => ({
  platformSettingsService: { get: async () => ({ proxyHitRetentionDays: 30 }) },
}));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/projects/[id]/analytics/route';

const get = () => GET(new NextRequest('http://localhost/api/projects/p1/analytics'), { params: Promise.resolve({ id: 'p1' }) });

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: new Date('2026-12-03T10:00:00Z') });
});
afterEach(() => jest.useRealTimers());

it('answers 14 daily traffic slots from one grouped query, filling days without hits with 0', async () => {
  const res = await get();
  expect(res.status).toBe(200);
  const { data } = await res.json();

  const { hitsByDay } = data.traffic;
  expect(hitsByDay).toHaveLength(14);
  expect(hitsByDay[0]).toEqual({ date: '2026-11-20', count: 2 });
  expect(hitsByDay[13]).toEqual({ date: '2026-12-03', count: 5 });
  expect(hitsByDay.slice(1, 13).every((d: { count: number }) => d.count === 0)).toBe(true);
  expect(hitsByDay.map((d: { date: string }) => d.date)).not.toContain('2026-11-19');

  // Counted from the first slot's midnight, for this project only, without loading hit rows.
  expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
  // The project, then the visit filter: loads the app never answered are not visits.
  expect(mockPrisma.$queryRaw.mock.calls[0].slice(1)).toEqual([
    '2026-11-20', expect.objectContaining({ values: ['p1'] }), expect.objectContaining({ values: [499, 502, 504] }),
  ]);
  expect(mockPrisma.proxyHit.findMany).not.toHaveBeenCalled();
});

it('keeps the response shape the project page reads', async () => {
  const { success, data } = await (await get()).json();
  expect(success).toBe(true);
  expect(Object.keys(data).sort()).toEqual(
    ['avgBuildMs', 'deploysByDay', 'deploysThisWeek', 'liveSinceMs', 'recentBuildTimes', 'successRate', 'totalDeployments', 'traffic'],
  );
  expect(data.deploysByDay).toHaveLength(14);
  expect(data.traffic).toMatchObject({
    totalHits: 9,
    hitsThisWeek: 9,
    deviceBreakdown: { mobile: 4, desktop: 3, bot: 0, unknown: 2 },
  });
});

it('answers every slot as 0 when the project has no traffic', async () => {
  mockPrisma.$queryRaw.mockResolvedValueOnce([]);
  const { data } = await (await get()).json();
  expect(data.traffic.hitsByDay).toHaveLength(14);
  expect(data.traffic.hitsByDay.every((d: { count: number }) => d.count === 0)).toBe(true);
});

it('queries nothing for a project the caller cannot see', async () => {
  mockGetById.mockRejectedValueOnce(new NotFoundError('Project'));
  expect((await get()).status).toBe(404);
  expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
  expect(mockPrisma.proxyHit.count).not.toHaveBeenCalled();
});
