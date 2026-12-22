import { NextRequest } from 'next/server';

type ProxyHits = typeof import('@/lib/proxy-hits');
type Row = { projectId: string; path: string; referer: string | null; device: string; status: number; durationMs: number; createdAt: Date };

const createMany = jest.fn();
const findFirst = jest.fn();
const findProjects = jest.fn();
const mockWarn = jest.fn();

jest.mock('@/lib/prisma', () => ({
  prisma: {
    deployment: { findFirst: (...args: unknown[]) => findFirst(...args) },
    project: { findMany: (...args: unknown[]) => findProjects(...args) },
    proxyHit: { createMany: (...args: unknown[]) => createMany(...args) },
  },
}));
jest.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: (...args: unknown[]) => mockWarn(...args), info: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));
jest.mock('@/lib/config', () => ({
  getConfig: () => ({ BASE_DOMAIN: 'app.test', NODE_ENV: 'production' }),
}));
// Redis and GeoIP are tested in visitor-id.test.ts; here each visitor gets a stand-in id.
const identifyVisitors = jest.fn(async (hits: { ip: string; ua: string }[]) =>
  hits.map((hit) => ({ visitorHash: `hash:${hit.ip}`, sessionId: 'session', country: null })));
jest.mock('@/lib/visitor-id', () => ({ identifyVisitors: (...args: [never]) => identifyVisitors(...args) }));
jest.mock('@/services/project-access', () => ({ projectAccessService: {} }));
jest.mock('@/services/auth', () => ({ authService: {} }));

const hit = (path = '/', projectId = 'p1') => ({ projectId, path, referer: null, device: 'desktop', status: 200, durationMs: 12 });
/** Paths of every row written so far, in order. */
const written = () => createMany.mock.calls.flatMap(([{ data }]: [{ data: Row[] }]) => data.map((row) => row.path));
/** A createMany that waits until `release` is called, like a slow database. */
function slowWrites() {
  let release = () => {};
  createMany.mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
  return () => release();
}

let hits: ProxyHits;

beforeEach(async () => {
  jest.useFakeTimers({ now: new Date('2026-12-03T12:00:00Z'), doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
  jest.resetModules();
  jest.clearAllMocks();
  delete (globalThis as { proxyHitsDropped?: unknown }).proxyHitsDropped;
  createMany.mockResolvedValue({ count: 0 });
  hits = await import('@/lib/proxy-hits');
});

afterEach(() => {
  jest.useRealTimers();
});

describe('proxy hit batching', () => {
  it('writes the hits of the last few seconds in one createMany, stamped with when they came in', async () => {
    hits.recordProxyHit({ projectId: 'p1', path: '/', referer: 'https://ref.test/', device: 'mobile', status: 503, durationMs: 40 });
    jest.setSystemTime(new Date('2026-12-03T12:00:02Z'));
    hits.recordProxyHit(hit('/about', 'p2'));

    await jest.advanceTimersByTimeAsync(4_999);
    expect(createMany).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(createMany).toHaveBeenCalledTimes(1);
    expect(createMany).toHaveBeenCalledWith({
      data: [
        { projectId: 'p1', path: '/', referer: 'https://ref.test/', device: 'mobile', status: 503, durationMs: 40, createdAt: new Date('2026-12-03T12:00:00Z') },
        { projectId: 'p2', path: '/about', referer: null, device: 'desktop', status: 200, durationMs: 12, createdAt: new Date('2026-12-03T12:00:02Z') },
      ],
    });

    await jest.advanceTimersByTimeAsync(60_000);
    expect(createMany).toHaveBeenCalledTimes(1);
  });

  it('writes as soon as a batch of 500 fills, without waiting for the timer', async () => {
    for (let i = 0; i < 499; i++) hits.recordProxyHit(hit(`/p${i}`));
    expect(createMany).not.toHaveBeenCalled();
    hits.recordProxyHit(hit('/p499'));
    expect(createMany).toHaveBeenCalledTimes(1);
    expect(createMany.mock.calls[0][0].data).toHaveLength(500);

    hits.recordProxyHit(hit('/late'));
    await jest.advanceTimersByTimeAsync(5_000);
    expect(createMany).toHaveBeenCalledTimes(2);
    expect(written()).toHaveLength(501);
    expect(written().at(-1)).toBe('/late');
  });

  it('runs one write at a time, and writes what came in meanwhile once it finishes', async () => {
    const release = slowWrites();
    for (let i = 0; i < 500; i++) hits.recordProxyHit(hit());
    for (let i = 0; i < 700; i++) hits.recordProxyHit(hit('/next'));
    await jest.advanceTimersByTimeAsync(30_000);
    expect(createMany).toHaveBeenCalledTimes(1);

    createMany.mockResolvedValue({ count: 0 });
    release();
    await jest.advanceTimersByTimeAsync(5_000);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(createMany).toHaveBeenCalledTimes(3);
    expect(createMany.mock.calls.map(([{ data }]) => data.length)).toEqual([500, 500, 200]);
  });

  it('holds at most 5,000 hits while writes fall behind, and logs how many it dropped', async () => {
    const release = slowWrites();
    for (let i = 0; i < 500; i++) hits.recordProxyHit(hit('/first'));
    for (let i = 0; i < 5_000; i++) hits.recordProxyHit(hit('/kept'));
    for (let i = 0; i < 25; i++) hits.recordProxyHit(hit('/dropped'));

    createMany.mockResolvedValue({ count: 0 });
    release();
    for (let i = 0; i < 12; i++) await jest.advanceTimersByTimeAsync(5_000);

    expect(written()).toHaveLength(5_500);
    expect(written()).not.toContain('/dropped');
    expect(mockWarn).toHaveBeenCalledTimes(1);
    expect(mockWarn).toHaveBeenCalledWith('Analytics hits dropped while writes fell behind', { dropped: 25 });
    // The running total is not reset by the log line.
    expect(hits.droppedProxyHits()).toBe(25);
  });

  it('logs and drops a batch the database refuses, without throwing, and keeps counting', async () => {
    createMany.mockRejectedValueOnce(new Error('connection refused'));
    hits.recordProxyHit(hit('/lost'));
    await jest.advanceTimersByTimeAsync(5_000);
    expect(mockWarn).toHaveBeenCalledWith('Could not save analytics hits; dropped them', { count: 1, error: 'connection refused' });

    hits.recordProxyHit(hit('/saved'));
    await jest.advanceTimersByTimeAsync(5_000);
    expect(createMany).toHaveBeenCalledTimes(2);
    expect(createMany.mock.calls[1][0].data.map((row: Row) => row.path)).toEqual(['/saved']);
    expect(hits.droppedProxyHits()).toBe(1);
  });

  it('shares the dropped total with every copy of the module, as each route bundle loads its own', async () => {
    createMany.mockRejectedValueOnce(new Error('connection refused'));
    hits.recordProxyHit(hit('/lost'));
    await jest.advanceTimersByTimeAsync(5_000);
    jest.resetModules();
    const other: ProxyHits = await import('@/lib/proxy-hits');
    expect(other).not.toBe(hits);
    expect(other.droppedProxyHits()).toBe(1);
  });

  it('keeps the other sites\' hits when a project in the batch was deleted meanwhile', async () => {
    createMany.mockRejectedValueOnce(Object.assign(new Error('Foreign key constraint failed'), { code: 'P2003' }));
    findProjects.mockResolvedValueOnce([{ id: 'p2' }]);
    hits.recordProxyHit(hit('/gone', 'p1'));
    hits.recordProxyHit(hit('/a', 'p2'));
    hits.recordProxyHit(hit('/b', 'p2'));
    await jest.advanceTimersByTimeAsync(5_000);

    expect(findProjects).toHaveBeenCalledWith({ where: { id: { in: ['p1', 'p2'] } }, select: { id: true } });
    expect(createMany).toHaveBeenCalledTimes(2);
    expect(createMany.mock.calls[1][0].data.map((row: Row) => row.path)).toEqual(['/a', '/b']);
    expect(mockWarn).not.toHaveBeenCalled();
  });

  it('holds at most 512 characters of a user agent until the batch is written', async () => {
    hits.recordProxyHit({ ...hit(), visitor: { ip: '203.0.113.9', ua: 'U'.repeat(16_000) } });
    await jest.advanceTimersByTimeAsync(5_000);
    expect(identifyVisitors).toHaveBeenCalledWith([expect.objectContaining({ ip: '203.0.113.9', ua: 'U'.repeat(512) })]);
  });

  it('a flush with nothing waiting does not touch the database', async () => {
    await hits.flushProxyHits();
    expect(createMany).not.toHaveBeenCalled();
  });

  it('counts pages, not the scripts, styles, images, fonts and media they load', async () => {
    const assets = [
      '/app.js', '/chunk.mjs', '/Style.CSS', '/app.js.map', '/logo.png', '/a.jpg', '/b.JPEG', '/c.gif', '/d.svg',
      '/e.webp', '/f.avif', '/favicon.ico', '/f.woff', '/f.woff2', '/f.ttf', '/f.otf', '/f.eot', '/v.mp4',
      '/v.webm', '/s.mp3', '/m.wasm', '/_next/static/chunks/main.js', '/_next/data/build/index.json',
    ];
    const pages = ['/', '/about', '/blog/post/', '/index.html', '/api/data.json', '/feed.xml', '/docs/v1.2', '/js'];
    for (const path of [...assets, ...pages]) hits.recordProxyHit(hit(path));

    await jest.advanceTimersByTimeAsync(5_000);
    expect(written()).toEqual(pages);
  });
});

describe('proxy route', () => {
  const realFetch = global.fetch;

  beforeEach(() => {
    findFirst.mockResolvedValue({
      containerPort: 4123,
      servingMethod: 'CONTAINER',
      projectId: 'p1',
      project: { id: 'p1', isPrivate: false, userId: 'u1', user: { suspendedAt: null } },
    });
    global.fetch = jest.fn(async () => new Response('ok', { status: 200 })) as typeof fetch;
  });

  afterAll(() => {
    global.fetch = realFetch;
  });

  it('records the page a visitor opens in the next batch, and not the assets it loads', async () => {
    const { GET } = await import('@/app/api/proxy/[slug]/[[...path]]/route');
    const visit = (path: string[]) => GET(
      new NextRequest(`https://shop.app.test/${path.join('/')}`, {
        headers: { host: 'shop.app.test', referer: 'https://search.test/', 'user-agent': 'Mozilla/5.0 (iPhone) Mobile' },
      }),
      { params: Promise.resolve({ slug: 'shop', path }) },
    );

    expect((await visit(['about'])).status).toBe(200);
    expect((await visit(['assets', 'app.js'])).status).toBe(200);
    expect((await visit(['logo.png'])).status).toBe(200);
    expect(createMany).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(5_000);
    expect(createMany).toHaveBeenCalledTimes(1);
    expect(createMany.mock.calls[0][0].data).toEqual([
      {
        projectId: 'p1', path: '/about', referer: 'search.test', device: 'mobile',
        status: 200, durationMs: expect.any(Number), createdAt: expect.any(Date),
        browser: 'other', os: 'iOS', channel: 'referral', utmSource: null, utmMedium: null, utmCampaign: null,
        visitorHash: 'hash:unknown', sessionId: 'session', country: null,
      },
    ]);
    // The IP and user agent are only passed to the hashing, never written.
    expect(identifyVisitors).toHaveBeenCalledWith([
      { ip: 'unknown', ua: 'Mozilla/5.0 (iPhone) Mobile', projectId: 'p1', createdAt: expect.any(Date) },
    ]);
  });

  it('counts page loads (browser prefetches included), not API calls, preflights or Next.js RSC requests', async () => {
    const route = await import('@/app/api/proxy/[slug]/[[...path]]/route');
    const send = (method: keyof typeof route, path: string, headers: Record<string, string> = {}) => route[method as 'GET'](
      new NextRequest(`https://shop.app.test${path}`, { method, headers: { host: 'shop.app.test', ...headers } }),
      { params: Promise.resolve({ slug: 'shop', path: path.split('/').filter(Boolean) }) },
    );

    await send('POST', '/api/cart');
    await send('OPTIONS', '/api/cart');
    await send('HEAD', '/');
    await send('GET', '/api/cart', { 'sec-fetch-mode': 'cors' });
    await send('GET', '/about', { rsc: '1', 'next-router-prefetch': '1' });
    await send('GET', '/next', { 'sec-fetch-mode': 'navigate', 'sec-purpose': 'prefetch;prerender' });
    await send('GET', '/old-prefetch', { purpose: 'Prefetch' });
    await send('GET', '/pricing', { 'sec-fetch-mode': 'navigate' });
    await send('GET', '/crawled');

    await jest.advanceTimersByTimeAsync(5_000);
    expect(written()).toEqual(['/next', '/old-prefetch', '/pricing', '/crawled']);
  });

  it('keeps only the lowercased referrer host, and labels self-identified bots', async () => {
    const { GET } = await import('@/app/api/proxy/[slug]/[[...path]]/route');
    const visit = (headers: Record<string, string>) => GET(
      new NextRequest('https://shop.app.test/', { headers: { host: 'shop.app.test', ...headers } }),
      { params: Promise.resolve({ slug: 'shop', path: [] }) },
    );

    await visit({ referer: 'https://WWW.Search.Test:8443/q?secret=1', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0)' });
    await visit({ referer: 'not a url', 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' });
    await visit({ 'user-agent': 'python-requests/2.31' });
    await visit({ 'user-agent': 'Mozilla/5.0 (Linux; Android 14) Mobile' });
    await visit({});

    await jest.advanceTimersByTimeAsync(5_000);
    expect(createMany.mock.calls.flatMap(([{ data }]: [{ data: Row[] }]) => data.map((row) => [row.referer, row.device]))).toEqual([
      ['www.search.test', 'desktop'], [null, 'bot'], [null, 'bot'], [null, 'mobile'], [null, 'unknown'],
    ]);
  });

  /** A fetch that only settles when its signal aborts, like an app that never answers. */
  const hangingFetch = () => jest.fn((_url: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
  }));
  const open = async (path: string, signal?: AbortSignal) => {
    const { GET } = await import('@/app/api/proxy/[slug]/[[...path]]/route');
    return GET(
      new NextRequest(`https://shop.app.test/${path}`, { headers: { host: 'shop.app.test' }, signal }),
      { params: Promise.resolve({ slug: 'shop', path: [path] }) },
    );
  };
  const statuses = () => createMany.mock.calls.flatMap(([{ data }]: [{ data: Row[] }]) => data.map((row) => [row.path, row.status, row.durationMs]));

  it('records what the visitor got when the app fails: its own 5xx, 502 when unreachable, 504 when it never answers', async () => {
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce(new Response('boom', { status: 500 }))
      .mockRejectedValueOnce(new TypeError('fetch failed'));
    expect((await open('a')).status).toBe(500);
    expect((await open('b')).status).toBe(502);
    global.fetch = hangingFetch() as typeof fetch;
    const slow = open('c');
    await jest.advanceTimersByTimeAsync(60_000);
    expect((await slow).status).toBe(504);

    await jest.advanceTimersByTimeAsync(5_000);
    expect(statuses()).toEqual([['/a', 500, 0], ['/b', 502, 0], ['/c', 504, 60_000]]);
  });

  it('records a visitor who left before the app answered as 499 with their wait, not as a 5xx', async () => {
    global.fetch = hangingFetch() as typeof fetch;
    const visitor = new AbortController();
    const pending = open('gone', visitor.signal);
    await jest.advanceTimersByTimeAsync(1_000);
    visitor.abort();
    await pending;

    await jest.advanceTimersByTimeAsync(5_000);
    expect(statuses()).toEqual([['/gone', 499, 1_000]]);
  });

  it('records nothing for a site with analytics off', async () => {
    findFirst.mockResolvedValue({
      containerPort: 4123, servingMethod: 'CONTAINER', projectId: 'p1',
      project: { id: 'p1', analytics: 'off', isPrivate: false, userId: 'u1', user: { suspendedAt: null } },
    });
    expect((await open('about')).status).toBe(200);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(createMany).not.toHaveBeenCalled();
  });

  it('keeps campaign tags, hides email addresses in paths, and hashes no bot', async () => {
    const { GET } = await import('@/app/api/proxy/[slug]/[[...path]]/route');
    const visit = (url: string, headers: Record<string, string>) => GET(
      new NextRequest(url, { headers: { host: 'shop.app.test', 'x-real-ip': '203.0.113.9', ...headers } }),
      { params: Promise.resolve({ slug: 'shop', path: new URL(url).pathname.split('/').filter(Boolean).map(decodeURIComponent) }) },
    );
    const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
    await visit(`https://shop.app.test/u/me%40mail.com/orders?utm_source=news&utm_campaign=${'x'.repeat(150)}`, { 'user-agent': chrome });
    await visit('https://shop.app.test/', { 'user-agent': chrome, referer: 'https://shop.app.test/about', 'sec-ch-ua-platform': '"macOS"' });
    await visit('https://shop.app.test/', { 'user-agent': 'Googlebot/2.1', referer: 'https://www.google.co.in/' });

    await jest.advanceTimersByTimeAsync(5_000);
    const rows = createMany.mock.calls[0][0].data;
    expect(rows[0]).toMatchObject({
      path: '/u/[email]/orders', channel: 'campaign', utmSource: 'news', utmCampaign: 'x'.repeat(100), utmMedium: null,
      browser: 'Chrome', os: 'Windows', visitorHash: 'hash:203.0.113.9',
    });
    expect(rows[1]).toMatchObject({ channel: 'direct', os: 'macOS' });
    expect(rows[2]).toMatchObject({ device: 'bot', channel: 'search' });
    expect(rows[2]).not.toHaveProperty('visitorHash');
    for (const row of rows) expect(row).not.toHaveProperty('visitor');
  });
});
