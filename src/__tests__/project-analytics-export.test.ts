import { NotFoundError } from '@/lib/errors';

jest.mock('@/lib/get-session', () => ({ getSession: async () => ({ userId: 'u1', email: 'u1@entri.me', role: 'USER' }) }));
const mockGetById = jest.fn<Promise<unknown>, [string, string]>(async () => ({ id: 'p1', slug: 'blog' }));
jest.mock('@/services/project', () => ({ projectService: { getById: (id: string, userId: string) => mockGetById(id, userId) } }));
jest.mock('@/services/platform-settings/platform-settings.service', () => ({
  platformSettingsService: { get: async () => ({ proxyHitRetentionDays: 90 }) },
}));
const mockDaily = jest.fn(async () => [
  { date: '2026-12-02', views: 0, visitors: 0, sessions: 0, bounces: 0 },
  { date: '2026-12-03', views: 9, visitors: 4, sessions: 5, bounces: 2 },
]);
jest.mock('@/services/analytics/site-stats.service', () => ({ siteStatsService: { daily: (...args: unknown[]) => mockDaily(...(args as [])) } }));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/projects/[id]/analytics/export/route';

const get = (query: string) =>
  GET(new NextRequest(`http://localhost/api/projects/p1/analytics/export${query}`), { params: Promise.resolve({ id: 'p1' }) });

beforeEach(() => jest.clearAllMocks());

it("downloads the owner's views per day as CSV", async () => {
  const res = await get('?days=365');
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
  expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="blog-analytics-365d-\d{4}-\d{2}-\d{2}\.csv"$/);
  expect(await res.text()).toBe(
    'date,views,visitors,sessions,bounces,bounce_rate\r\n2026-12-02,0,0,0,0,\r\n2026-12-03,9,4,5,2,0.400\r\n',
  );
  expect(mockGetById).toHaveBeenCalledWith('p1', 'u1');
  expect(mockDaily).toHaveBeenCalledWith('p1', 365, 90);
});

it('rejects a range it does not offer, and reads nothing for a project the caller cannot see', async () => {
  expect((await get('?days=5000')).status).toBe(400);
  mockGetById.mockRejectedValueOnce(new NotFoundError('Project'));
  expect((await get('?days=7')).status).toBe(404);
  expect(mockDaily).not.toHaveBeenCalled();
});
