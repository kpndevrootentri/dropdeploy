import { NextRequest } from 'next/server';

const findFirst = jest.fn();
const mockServeStaticFile = jest.fn();
const verifySiteSession = jest.fn();
const canView = jest.fn();
const needsVerifiedEmail = jest.fn(async () => false);
const mockConfig: Record<string, string | undefined> = {
  BASE_DOMAIN: 'app.test',
  NODE_ENV: 'production',
  STATIC_SERVE_DIR: '/srv/static-sites',
};

jest.mock('@/lib/prisma', () => ({
  prisma: {
    deployment: { findFirst: (...args: unknown[]) => findFirst(...args) },
    proxyHit: { create: () => Promise.resolve() },
  },
}));
jest.mock('@/lib/config', () => ({ getConfig: () => mockConfig }));
jest.mock('@/lib/static-serve', () => ({ serveStaticFile: (...args: unknown[]) => mockServeStaticFile(...args) }));
jest.mock('@/services/project-access', () => ({ projectAccessService: {
  canView: (...args: unknown[]) => canView(...args),
  needsVerifiedEmail: (...args: unknown[]) => needsVerifiedEmail(...(args as [])),
} }));
jest.mock('@/services/auth', () => ({ authService: { verifySiteSession: (...args: unknown[]) => verifySiteSession(...args) } }));

import { GET } from '@/app/api/proxy/[slug]/[[...path]]/route';
import { clearProxyCache } from '@/lib/proxy-cache';

const site = (overrides: { servingMethod?: string; containerPort?: number | null; stoppedAt?: Date | null; isPrivate?: boolean } = {}) => ({
  containerPort: overrides.containerPort === undefined ? 4123 : overrides.containerPort,
  servingMethod: overrides.servingMethod ?? 'CONTAINER',
  projectId: 'p1',
  project: { id: 'p1', isPrivate: overrides.isPrivate ?? false, userId: 'u1', cohortId: null, stoppedAt: overrides.stoppedAt ?? null, user: { suspendedAt: null } },
});

const BROWSER_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

const open = (accept?: string, headers: Record<string, string> = {}) =>
  GET(
    new NextRequest('https://shop.app.test/', { headers: { host: 'shop.app.test', ...(accept ? { accept } : {}), ...headers } }),
    { params: Promise.resolve({ slug: 'shop', path: [] }) },
  );

describe('proxy error responses for visitors', () => {
  const realFetch = global.fetch;
  const upstream = jest.fn();

  beforeAll(() => { global.fetch = upstream as unknown as typeof fetch; });
  afterAll(() => { global.fetch = realFetch; });
  beforeEach(() => {
    jest.clearAllMocks();
    clearProxyCache();
    upstream.mockRejectedValue(new Error('ECONNREFUSED'));
    mockServeStaticFile.mockResolvedValue(null);
    mockConfig.NEXT_PUBLIC_APP_URL = 'https://dash.test/';
  });

  it.each([
    ['no deployment', null, 404, 'Site not found', 'No active deployment found for "shop"'],
    ['a container deployment without a port', site({ containerPort: null }), 404, 'Site not found', 'No active deployment found for "shop"'],
    ['a stopped site', site({ stoppedAt: new Date() }), 503, 'Site paused', 'This site is unavailable.'],
    ['a static site with no files', site({ servingMethod: 'STATIC_FILES', containerPort: null }), 404, 'Page not found', 'Static files not found. Try redeploying.'],
    ['an app that cannot be reached', site(), 502, 'Site is starting up', 'Failed to reach the deployed app. It may still be starting up.'],
  ])('for %s: a page for a browser, JSON for fetch, same status', async (_, deployment, status, heading, error) => {
    findFirst.mockResolvedValue(deployment);

    const page = await open(BROWSER_ACCEPT);
    expect(page.status).toBe(status);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(page.headers.get('vary')).toBe('Accept');
    const html = await page.text();
    expect(html).toContain(`<h2>${heading}</h2>`);
    expect(html).not.toContain('Try redeploying');
    expect(html).toContain('@media (prefers-reduced-motion: reduce) {\n    .orb, .d { animation: none; }');

    for (const accept of [undefined, 'application/json', '*/*']) {
      const json = await open(accept);
      expect(json.status).toBe(status);
      expect(json.headers.get('vary')).toBe('Accept');
      expect(await json.json()).toEqual({ error });
    }
  });

  it('answers a hung app with 504, as a page for a browser', async () => {
    jest.useFakeTimers();
    try {
      findFirst.mockResolvedValue(site());
      upstream.mockImplementation((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted')))));
      const pending = open(BROWSER_ACCEPT);
      await jest.advanceTimersByTimeAsync(60_000);
      const res = await pending;
      expect(res.status).toBe(504);
      expect(await res.text()).toContain('<h2>Site not responding</h2>');
    } finally {
      jest.useRealTimers();
    }
  });

  it('links a signed-out visitor of a private site to the dashboard sign-in', async () => {
    findFirst.mockResolvedValue(site({ isPrivate: true }));
    const res = await open();
    expect(res.status).toBe(401);
    const html = await res.text();
    expect(html).toContain('This site is private. Sign in to Entrify, then reload this page.');
    expect(html).toContain('<a class="btn" target="_blank" rel="noopener" href="https://dash.test/login">Sign in</a>');
    expect(upstream).not.toHaveBeenCalled();
  });

  it('shows the sign-in text without a link when the dashboard URL is not configured', async () => {
    delete mockConfig.NEXT_PUBLIC_APP_URL;
    findFirst.mockResolvedValue(site({ isPrivate: true }));
    const html = await (await open()).text();
    expect(html).toContain('This site is private. Sign in to Entrify, then reload this page.');
    expect(html).not.toContain('class="btn"');
  });

  it('tells a signed-in visitor the access rules do not allow that they have no access, without a sign-in link', async () => {
    findFirst.mockResolvedValue(site({ isPrivate: true }));
    verifySiteSession.mockResolvedValue({ userId: 'm1', email: 'm@x.test', role: 'USER', mustResetPassword: false });
    canView.mockResolvedValue(false);
    const res = await open(undefined, { cookie: 'site-view=tok' });
    expect(res.status).toBe(401);
    const html = await res.text();
    expect(html).toContain("You don't have access to this site. Ask its owner to add you.");
    expect(html).not.toContain('class="btn"');
  });

  it('tells a listed visitor whose email is not verified to verify it, linking to Forgot password', async () => {
    findFirst.mockResolvedValue(site({ isPrivate: true }));
    verifySiteSession.mockResolvedValue({ userId: 'm1', email: 'm@x.test', role: 'USER', mustResetPassword: false });
    canView.mockResolvedValue(false);
    needsVerifiedEmail.mockResolvedValueOnce(true);
    const res = await open(undefined, { cookie: 'site-view=tok' });
    expect(res.status).toBe(401);
    const html = await res.text();
    expect(html).toContain('your email is not verified yet');
    expect(html).toContain('href="https://dash.test/forgot-password">Forgot password</a>');
    expect(html).not.toContain('Ask its owner to add you');
  });

  it('sends a visitor who must still set a password to sign in', async () => {
    findFirst.mockResolvedValue(site({ isPrivate: true }));
    verifySiteSession.mockResolvedValue({ userId: 'm1', email: 'm@x.test', role: 'USER', mustResetPassword: true });
    const html = await (await open(undefined, { cookie: 'site-view=tok' })).text();
    expect(html).toContain('<a class="btn" target="_blank" rel="noopener" href="https://dash.test/login">Sign in</a>');
    expect(canView).not.toHaveBeenCalled();
  });

  it('offers no sign-in link on a custom domain', async () => {
    findFirst.mockResolvedValue(site({ isPrivate: true }));
    const res = await open(undefined, { host: 'shop.example.com' });
    expect(res.status).toBe(401);
    const html = await res.text();
    expect(html).toContain("You don't have permission to view this page.");
    expect(html).not.toContain('class="btn"');
  });
});
