import { NextRequest } from 'next/server';

const findFirst = jest.fn();
const mockServeStaticFile = jest.fn();

jest.mock('@/lib/prisma', () => ({
  prisma: {
    deployment: { findFirst: (...args: unknown[]) => findFirst(...args) },
    proxyHit: { create: () => Promise.resolve() },
  },
}));
jest.mock('@/lib/config', () => ({
  getConfig: () => ({ BASE_DOMAIN: 'app.test', NODE_ENV: 'production', STATIC_SERVE_DIR: '/srv/static-sites' }),
}));
jest.mock('@/lib/static-serve', () => ({ serveStaticFile: (...args: unknown[]) => mockServeStaticFile(...args) }));
jest.mock('@/services/project-access', () => ({ projectAccessService: {} }));
jest.mock('@/services/auth', () => ({ authService: {} }));

import { GET } from '@/app/api/proxy/[slug]/[[...path]]/route';
import { clearProxyCache } from '@/lib/proxy-cache';

describe('proxy route for a stopped project', () => {
  const realFetch = global.fetch;
  const upstream = jest.fn();

  beforeAll(() => { global.fetch = upstream as unknown as typeof fetch; });
  afterAll(() => { global.fetch = realFetch; });
  beforeEach(() => clearProxyCache());

  it.each([
    ['STATIC_FILES', 'whose project is stopped', new Date(), null],
    ['CONTAINER', 'whose project is stopped', new Date(), null],
    // Suspended without the project being marked stopped, as before suspension stopped sites.
    ['STATIC_FILES', 'whose owner is suspended', null, new Date()],
    ['CONTAINER', 'whose owner is suspended', null, new Date()],
  ])('refuses to serve a %s site %s', async (servingMethod, _, stoppedAt, suspendedAt) => {
    findFirst.mockResolvedValue({
      containerPort: 4123,
      servingMethod,
      projectId: 'p1',
      project: { id: 'p1', isPrivate: false, userId: 'u1', cohortId: null, stoppedAt, user: { suspendedAt } },
    });
    const res = await GET(
      new NextRequest('https://shop.app.test/', { headers: { host: 'shop.app.test' } }),
      { params: Promise.resolve({ slug: 'shop', path: [] }) },
    );
    expect(res.status).toBe(503);
    expect(mockServeStaticFile).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
  });
});
