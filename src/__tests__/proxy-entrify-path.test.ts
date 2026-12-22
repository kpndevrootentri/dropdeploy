import { NextRequest } from 'next/server';

const findFirst = jest.fn();
const collectSiteEvent = jest.fn();

jest.mock('@/lib/prisma', () => ({ prisma: { deployment: { findFirst: (...args: unknown[]) => findFirst(...args) } } }));
jest.mock('@/lib/config', () => ({
  getConfig: () => ({ BASE_DOMAIN: 'app.test', NODE_ENV: 'production', STATIC_SERVE_DIR: '/srv/static-sites' }),
}));
jest.mock('@/lib/site-events', () => ({ collectSiteEvent: (...args: unknown[]) => collectSiteEvent(...args) }));
jest.mock('@/services/project-access', () => ({ projectAccessService: {} }));
jest.mock('@/services/auth', () => ({ authService: {} }));

import { GET, POST } from '@/app/api/proxy/[slug]/[[...path]]/route';
import { clearProxyCache } from '@/lib/proxy-cache';
import { ANALYTICS_SCRIPT, ANALYTICS_SCRIPT_VERSION } from '@/lib/analytics-script';

const call = (handler: typeof GET, path: string[], search = '', method = 'GET') => handler(
  new NextRequest(`https://shop.app.test/${path.join('/')}${search}`, { method, headers: { host: 'shop.app.test' } }),
  { params: Promise.resolve({ slug: 'shop', path }) },
);

beforeEach(() => {
  clearProxyCache();
  findFirst.mockReset();
  collectSiteEvent.mockReset();
});

it('serves the page script without looking the site up, cached for good under its version', async () => {
  const res = await call(GET, ['_entrify', 'a.js'], `?v=${ANALYTICS_SCRIPT_VERSION}`);
  expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
  expect(res.headers.get('cache-control')).toContain('immutable');
  expect(await res.text()).toBe(ANALYTICS_SCRIPT);
  expect(findFirst).not.toHaveBeenCalled();
  expect((await call(GET, ['_entrify', 'a.js'], '?v=old')).headers.get('cache-control')).toBe('public, max-age=300');
});

it('keeps the rest of /_entrify/ from the app', async () => {
  expect((await call(GET, ['_entrify', 'other'])).status).toBe(404);
  expect((await call(GET, ['_entrify', 'e'])).status).toBe(404);
});

it('hands events to the collector with the site the host resolved to', async () => {
  const project = { id: 'p1', analytics: 'full', isPrivate: false, userId: 'u1', cohortId: null, stoppedAt: null, user: { suspendedAt: null } };
  findFirst.mockResolvedValue({ containerPort: null, servingMethod: 'STATIC_FILES', projectId: 'p1', project });
  collectSiteEvent.mockResolvedValue(new Response(null, { status: 204 }));
  expect((await call(POST, ['_entrify', 'e'], '', 'POST')).status).toBe(204);
  expect(collectSiteEvent).toHaveBeenCalledWith(expect.anything(), project);
});
