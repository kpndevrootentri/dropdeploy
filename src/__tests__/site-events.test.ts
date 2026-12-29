import { NextRequest } from 'next/server';

const recordProxyHit = jest.fn();
const settings = { analyticsScript: true };
let count = 0;
const counts = new Map<string, number>();
const sadd = jest.fn();

jest.mock('@/lib/proxy-hits', () => ({ recordProxyHit: (...args: unknown[]) => recordProxyHit(...args) }));
jest.mock('@/services/platform-settings/platform-settings.service', () => ({
  platformSettingsService: { get: () => Promise.resolve(settings) },
}));
jest.mock('@/lib/redis', () => ({
  withRedisTimeout: <T>(p: Promise<T>) => p,
  getRedisConnection: () => ({
    // The site's counter starts at `count`; the per-IP ones from 0.
    incr: (key: string) => {
      const next = (counts.get(key) ?? (key.includes(':ip:') ? 0 : count)) + 1;
      counts.set(key, next);
      return Promise.resolve(next);
    },
    expire: () => Promise.resolve(1),
    multi: () => ({ sadd: (...a: unknown[]) => { sadd(...a); return { expire: () => ({ exec: () => Promise.resolve([]) }) }; } }),
  }),
}));

import { claimsFetchMetadata, collectSiteEvent, DAILY_EVENT_CAP, DAILY_EVENT_CAP_PER_IP } from '@/lib/site-events';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const project = { id: 'p1', analytics: 'full' };

let ip = 0;
function post(body: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest('https://shop.app.test/_entrify/e', {
    method: 'POST',
    // A new IP per request, so the rate limit stays out of the way.
    headers: { 'user-agent': UA, 'sec-fetch-site': 'same-origin', 'x-real-ip': `10.0.0.${++ip}`, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  recordProxyHit.mockClear();
  sadd.mockClear();
  settings.analyticsScript = true;
  count = 0;
  counts.clear();
});

it('records an engagement row for the Host-resolved site, enriched like a page view', async () => {
  const res = await collectSiteEvent(post({ t: 'engagement', p: '/a/me@example.com', a: 12_000, s: 80, projectId: 'other' }), project);
  expect(res.status).toBe(204);
  expect(recordProxyHit).toHaveBeenCalledWith(expect.objectContaining({
    projectId: 'p1', path: '/a/[email]', type: 'engagement', engagedMs: 12_000, scrollPct: 80,
    status: null, browser: 'Chrome', os: 'macOS', device: 'desktop', visitor: { ip: expect.any(String), ua: UA },
  }));
});

it('records custom events with their props', async () => {
  await collectSiteEvent(post({ t: 'event', p: '/', n: 'Plan chosen', d: { plan: 'pro' } }), project);
  expect(recordProxyHit).toHaveBeenCalledWith(expect.objectContaining({ type: 'event', eventName: 'Plan chosen', props: { plan: 'pro' } }));
});

it.each([
  ['an unsafe event name', { t: 'event', p: '/', n: '<img src=x>' }],
  ['too many props', { t: 'event', p: '/', n: 'x', d: { a: '1', b: '1', c: '1', d: '1', e: '1', f: '1' } }],
  ['a prop value over 100 characters', { t: 'event', p: '/', n: 'x', d: { a: 'x'.repeat(101) } }],
  ['an unknown type', { t: 'purchase', p: '/' }],
  ['a path that is not a path', { t: 'view', p: 'https://evil.test/' }],
  ['active time over 30 minutes', { t: 'engagement', p: '/', a: 30 * 60_000 + 1, s: 1 }],
  ['a body over 2 KB', JSON.stringify({ t: 'view', p: `/${'x'.repeat(2100)}` })],
  ['a body that is not JSON', 'view'],
])('drops %s', async (_, body) => {
  expect((await collectSiteEvent(post(body), project)).status).toBe(204);
  expect(recordProxyHit).not.toHaveBeenCalled();
});

it('drops bots, cross-site posts, sites not on full and everything while the platform switch is off', async () => {
  const view = { t: 'view', p: '/next' };
  await collectSiteEvent(post(view, { 'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)' }), project);
  await collectSiteEvent(post(view, { 'sec-fetch-site': 'cross-site' }), project);
  await collectSiteEvent(post(view), { id: 'p1', analytics: 'server' });
  settings.analyticsScript = false;
  await collectSiteEvent(post(view), project);
  expect(recordProxyHit).not.toHaveBeenCalled();
});

it('stops at the daily cap and marks the site capped once', async () => {
  count = DAILY_EVENT_CAP - 1;
  for (let i = 0; i < 3; i++) await collectSiteEvent(post({ t: 'view', p: '/' }), project);
  expect(recordProxyHit).toHaveBeenCalledTimes(1);
  expect(sadd).toHaveBeenCalledTimes(1);
  expect(sadd).toHaveBeenCalledWith(expect.stringMatching(/^analytics:capped:\d{4}-\d{2}-\d{2}$/), 'p1');
});

it('rate limits per site and IP', async () => {
  const req = () => post({ t: 'view', p: '/' }, { 'x-real-ip': '10.9.9.9' });
  for (let i = 0; i < 125; i++) await collectSiteEvent(req(), project);
  expect(recordProxyHit).toHaveBeenCalledTimes(120);
  // Another site on the same IP has its own limit.
  await collectSiteEvent(req(), { id: 'p2', analytics: 'full' });
  expect(recordProxyHit).toHaveBeenCalledTimes(121);
});

it('stops one IP at its daily share of a site, leaving the rest of the cap to others', async () => {
  counts.set(`analytics:events:${new Date().toISOString().slice(0, 10)}:p1:ip:10.8.8.8`, DAILY_EVENT_CAP_PER_IP - 1);
  await collectSiteEvent(post({ t: 'view', p: '/' }, { 'x-real-ip': '10.8.8.8' }), project);
  await collectSiteEvent(post({ t: 'view', p: '/' }, { 'x-real-ip': '10.8.8.8' }), project);
  await collectSiteEvent(post({ t: 'view', p: '/' }), project);
  expect(recordProxyHit).toHaveBeenCalledTimes(2);
});

it('drops posts without Sec-Fetch-Site from user agents that always send it', async () => {
  const without = (ua: string) => {
    const req = post({ t: 'view', p: '/' }, { 'user-agent': ua });
    req.headers.delete('sec-fetch-site');
    return req;
  };
  await collectSiteEvent(without(UA), project);
  expect(recordProxyHit).not.toHaveBeenCalled();
  // An older browser that never sends it is still counted.
  await collectSiteEvent(without('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6 Safari/605.1.15'), project);
  expect(recordProxyHit).toHaveBeenCalledTimes(1);
});

it.each([
  [UA, true],
  ['Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0', true],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1', true],
  ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.3 Safari/605.1.15', false],
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/70.0 Safari/537.36', false],
  ['curl/8.4.0', false],
])('claimsFetchMetadata(%s) is %s', (ua, expected) => {
  expect(claimsFetchMetadata(ua)).toBe(expected);
});

it('reads a padded user agent quickly', () => {
  // Big enough that the uncapped scan, quadratic in length, takes about a second.
  const ua = `Version/1.1 ${'Version/1.1 '.repeat(14000)}`;
  const start = performance.now();
  expect(claimsFetchMetadata(ua)).toBe(false);
  expect(performance.now() - start).toBeLessThan(50);
});
