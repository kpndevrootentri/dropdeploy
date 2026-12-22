// GET /api/projects/:id/analytics/engagement and PUT .../goals, with the repository and ownership check mocked.
import { NextRequest } from 'next/server';
import { NotFoundError } from '@/lib/errors';

jest.mock('@/lib/get-session', () => ({ getSession: async () => ({ userId: 'u1', email: 'u1@entri.me', role: 'USER' }) }));
jest.mock('@/lib/config', () => ({ getConfig: () => ({ BASE_DOMAIN: 'app.test', NODE_ENV: 'production' }) }));
const mockGetById = jest.fn(async (): Promise<unknown> => ({ id: 'p1', slug: 'shop', analytics: 'full', analyticsGoals: ['/thanks', 'Signup'] }));
const mockUpdate = jest.fn(async (_id: string, _userId: string, data: { analyticsGoals?: string[] }) => ({ analyticsGoals: data.analyticsGoals }));
jest.mock('@/services/project', () => ({
  projectService: {
    getById: () => mockGetById(),
    update: (id: string, userId: string, data: { analyticsGoals?: string[] }) => mockUpdate(id, userId, data),
  },
}));
jest.mock('@/services/platform-settings/platform-settings.service', () => ({
  platformSettingsService: { get: async () => ({ proxyHitRetentionDays: 90, analyticsScript: true }) },
}));
const mockRepo = {
  summary: jest.fn(async () => ({ views: 10, sessions: 4, engagedSessions: 3, activeMs: 50_000, engagedViews: 5, avgScrollPct: 62.5 })),
  topPagesByActiveTime: jest.fn(async () => []),
  events: jest.fn(async () => [{ name: 'Signup', count: 2, sessions: 1 }]),
  goals: jest.fn(async () => [{ goal: '/thanks', sessions: 2 }]),
  liveSessions: jest.fn(async () => 3),
};
jest.mock('@/repositories/engagement.repository', () => ({ engagementRepository: mockRepo }));

import { GET } from '@/app/api/projects/[id]/analytics/engagement/route';
import { PUT } from '@/app/api/projects/[id]/analytics/goals/route';

const params = { params: Promise.resolve({ id: 'p1' }) };

it('reports engagement per view and session, and each goal as a share of sessions', async () => {
  const res = await GET(new NextRequest('http://localhost/api/projects/p1/analytics/engagement?days=30'), params);
  const { data } = await res.json();
  expect(data).toMatchObject({
    siteUrl: 'https://shop.app.test',
    liveVisitors: 3,
    // 50 s over the 5 views in sessions that sent active time, not all 10.
    avgActiveMsPerView: 10_000,
    engagementRate: 0.75,
    avgScrollPct: 62.5,
    goals: [{ goal: '/thanks', sessions: 2, conversionRate: 0.5 }, { goal: 'Signup', sessions: 0, conversionRate: 0 }],
  });
  expect(mockRepo.goals).toHaveBeenCalledWith('p1', expect.any(String), ['/thanks', 'Signup']);
});

it('has no active time per view when no session sent any', async () => {
  mockRepo.summary.mockResolvedValueOnce({ views: 10, sessions: 4, engagedSessions: 0, activeMs: 0, engagedViews: 0, avgScrollPct: 62.5 });
  const { data } = await (await GET(new NextRequest('http://localhost/api/projects/p1/analytics/engagement'), params)).json();
  expect(data.avgActiveMsPerView).toBeNull();
});

it("answers 404 for someone else's project", async () => {
  mockGetById.mockRejectedValueOnce(new NotFoundError('Project'));
  expect((await GET(new NextRequest('http://localhost/api/projects/p1/analytics/engagement'), params)).status).toBe(404);
});

it('saves goals de-duplicated, and refuses ones that are neither a path nor an event name', async () => {
  const put = (goals: unknown) => PUT(new NextRequest('http://localhost/api/projects/p1/analytics/goals', { method: 'PUT', body: JSON.stringify({ goals }) }), params);
  expect((await (await put(['/thanks', ' /thanks ', 'Signup'])).json()).data.goals).toEqual(['/thanks', 'Signup']);
  expect(mockUpdate).toHaveBeenLastCalledWith('p1', 'u1', { analyticsGoals: ['/thanks', 'Signup'] });
  expect((await put(['<script>'])).status).toBe(400);
  expect((await put(['/thanks?x=1'])).status).toBe(400);
  expect((await put(['/thanks#top'])).status).toBe(400);
  expect((await put(Array.from({ length: 11 }, (_, i) => `/p${i}`))).status).toBe(400);
});
