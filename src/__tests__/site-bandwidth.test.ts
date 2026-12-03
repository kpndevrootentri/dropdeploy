import { NextRequest, NextResponse } from 'next/server';
import { STATIC_FILE_HEADER, STATIC_SIZE_HEADER } from '@/lib/static-serve';

type Bandwidth = typeof import('@/lib/site-bandwidth');

const GB = 1024 ** 3;
const mockConfig = {
  SITE_BANDWIDTH_GB_PER_DAY: 1,
  BASE_DOMAIN: 'app.test',
  NODE_ENV: 'production',
  STATIC_SERVE_DIR: '/srv/static-sites',
  INTERNAL_EDGE_TOKEN: undefined as string | undefined,
};
const mockWarn = jest.fn();
const findFirst = jest.fn();

/** A Redis with just what the counter uses: GET, and pipelines of INCRBY + EXPIRE. */
const mockStore = new Map<string, number>();
const mockTtl = new Map<string, number>();
const mockRedis = {
  get: jest.fn(async (key: string): Promise<string | null> => (mockStore.has(key) ? String(mockStore.get(key)) : null)),
  /** Hands the matching keys back two per call, so a full read needs several. */
  scan: jest.fn(async (cursor: string, _match: 'MATCH', pattern: string): Promise<[string, string[]]> => {
    const re = new RegExp(`^${pattern.replace(/\*/g, '[^:]*')}$`);
    const keys = [...mockStore.keys()].filter((k) => re.test(k));
    const at = Number(cursor);
    return [at + 2 >= keys.length ? '0' : String(at + 2), keys.slice(at, at + 2)];
  }),
  mget: jest.fn(async (keys: string[]) => keys.map((k) => (mockStore.has(k) ? String(mockStore.get(k)) : null))),
  pipeline: jest.fn(() => {
    const ops: Array<() => [null, number]> = [];
    const pipeline = {
      incrby(key: string, bytes: number) {
        ops.push(() => {
          mockStore.set(key, (mockStore.get(key) ?? 0) + bytes);
          return [null, mockStore.get(key)!];
        });
        return pipeline;
      },
      expire(key: string, seconds: number) {
        ops.push(() => [null, mockTtl.set(key, seconds) && 1]);
        return pipeline;
      },
      exec: async () => ops.map((op) => op()),
    };
    return pipeline;
  }),
};

jest.mock('@/lib/redis', () => ({ getRedisConnection: () => mockRedis }));
jest.mock('@/lib/config', () => ({ getConfig: () => mockConfig }));
jest.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: (...args: unknown[]) => mockWarn(...args), info: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));
jest.mock('@/lib/prisma', () => ({
  prisma: {
    deployment: { findFirst: (...args: unknown[]) => findFirst(...args) },
    proxyHit: { create: () => Promise.resolve() },
  },
}));
jest.mock('@/services/project-access', () => ({ projectAccessService: {} }));
jest.mock('@/services/auth', () => ({ authService: {} }));

const KEY = 'bw:p1:20261130';
/** Lets the background read or a flush finish. */
const settle = () => new Promise((resolve) => setImmediate(resolve));
const get = (headers: Record<string, string> = {}, method = 'GET') =>
  new NextRequest('https://shop.app.test/video.mp4', { method, headers });
/** A static file response as serveStaticFile sends it, streamed or handed to the edge. */
const staticFile = (size: number, opts: { status?: number; handedOff?: boolean } = {}) =>
  new NextResponse(opts.handedOff || opts.status === 304 ? null : 'x', {
    status: opts.status ?? 200,
    headers: { [STATIC_SIZE_HEADER]: String(size), ...(opts.handedOff && { [STATIC_FILE_HEADER]: '/shop/video.mp4' }) },
  });

let bw: Bandwidth;

beforeEach(async () => {
  jest.useFakeTimers({ now: new Date('2026-11-30T12:00:00Z'), doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
  jest.resetModules();
  jest.clearAllMocks();
  mockStore.clear();
  mockTtl.clear();
  mockConfig.SITE_BANDWIDTH_GB_PER_DAY = 1;
  bw = await import('@/lib/site-bandwidth');
});

afterEach(() => {
  jest.useRealTimers();
});

describe('site bandwidth cap', () => {
  it('is off at 0: never blocks, counts or touches Redis', async () => {
    mockConfig.SITE_BANDWIDTH_GB_PER_DAY = 0;
    mockStore.set(KEY, 10 * GB);
    const response = staticFile(500);

    expect(bw.isOverDailyLimit('p1')).toBe(false);
    expect(bw.meterResponse('p1', get(), response)).toBe(response);
    expect(response.headers.has(STATIC_SIZE_HEADER)).toBe(false);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(mockRedis.get).not.toHaveBeenCalled();
    expect(mockRedis.pipeline).not.toHaveBeenCalled();
  });

  it("blocks a site once today's total reaches the cap, without waiting on Redis, and logs it once", async () => {
    mockStore.set(KEY, GB);

    // The first check answers from memory and reads in the background.
    expect(bw.isOverDailyLimit('p1')).toBe(false);
    await settle();
    expect(bw.isOverDailyLimit('p1')).toBe(true);
    expect(bw.isOverDailyLimit('p1')).toBe(true);
    expect(mockWarn).toHaveBeenCalledTimes(1);
    expect(mockWarn).toHaveBeenCalledWith('Site reached its daily bandwidth limit', { projectId: 'p1', bytes: GB, limit: GB });

    mockStore.set('bw:p2:20261130', GB - 1);
    bw.isOverDailyLimit('p2');
    await settle();
    expect(bw.isOverDailyLimit('p2')).toBe(false);
  });

  it('starts every site again at midnight UTC, and Retry-After counts down to it', async () => {
    jest.setSystemTime(new Date('2026-11-30T23:59:59.500Z'));
    mockStore.set(KEY, GB);
    bw.isOverDailyLimit('p1');
    await settle();
    expect(bw.isOverDailyLimit('p1')).toBe(true);
    expect(bw.secondsUntilUtcMidnight()).toBe(1);

    jest.setSystemTime(new Date('2026-12-01T00:00:00Z'));
    expect(bw.isOverDailyLimit('p1')).toBe(false);
    await settle();
    expect(bw.isOverDailyLimit('p1')).toBe(false);
    expect(mockRedis.get).toHaveBeenLastCalledWith('bw:p1:20261201');
    expect(bw.secondsUntilUtcMidnight()).toBe(86_400);

    jest.setSystemTime(new Date('2026-12-01T12:00:00Z'));
    expect(bw.secondsUntilUtcMidnight()).toBe(43_200);
  });

  it('adds counts up in memory and flushes them in one pipeline every few seconds', async () => {
    bw.meterResponse('p1', get(), staticFile(100, { handedOff: true }));
    bw.meterResponse('p1', get(), staticFile(200, { handedOff: true }));
    bw.meterResponse('p2', get(), staticFile(50, { handedOff: true }));

    await jest.advanceTimersByTimeAsync(4_999);
    expect(mockRedis.pipeline).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(mockRedis.pipeline).toHaveBeenCalledTimes(1);
    expect(mockStore.get(KEY)).toBe(300);
    expect(mockStore.get('bw:p2:20261130')).toBe(50);
    expect(mockTtl.get(KEY)).toBe(2 * 24 * 60 * 60);

    // Nothing new, nothing sent.
    await jest.advanceTimersByTimeAsync(60_000);
    expect(mockRedis.pipeline).toHaveBeenCalledTimes(1);
  });

  it('counts bytes before they are flushed, and takes the total INCRBY answers', async () => {
    mockStore.set(KEY, GB - 100);
    bw.isOverDailyLimit('p1');
    await settle();
    expect(bw.isOverDailyLimit('p1')).toBe(false);

    bw.meterResponse('p1', get(), staticFile(100, { handedOff: true }));
    expect(bw.isOverDailyLimit('p1')).toBe(true);

    await bw.flushBandwidth();
    expect(bw.isOverDailyLimit('p1')).toBe(true);
    expect(mockRedis.get).toHaveBeenCalledTimes(1);
  });

  it("reads each site's total at most every 10 s", async () => {
    for (let i = 0; i < 5; i++) bw.isOverDailyLimit('p1');
    await settle();
    expect(mockRedis.get).toHaveBeenCalledTimes(1);

    jest.setSystemTime(Date.now() + 9_999);
    bw.isOverDailyLimit('p1');
    expect(mockRedis.get).toHaveBeenCalledTimes(1);

    jest.setSystemTime(Date.now() + 1);
    bw.isOverDailyLimit('p1');
    await settle();
    expect(mockRedis.get).toHaveBeenCalledTimes(2);
  });

  it('keeps serving when Redis fails, and logs that at most once a minute', async () => {
    const refused = new Error('connection refused');
    mockRedis.get.mockRejectedValueOnce(refused).mockRejectedValueOnce(refused);
    mockRedis.pipeline.mockImplementationOnce(() => {
      const failing = { incrby: () => failing, expire: () => failing, exec: () => Promise.reject(refused) };
      return failing as unknown as ReturnType<typeof mockRedis.pipeline>;
    });

    expect(bw.isOverDailyLimit('p1')).toBe(false);
    await settle();
    expect(bw.isOverDailyLimit('p1')).toBe(false);
    bw.meterResponse('p1', get(), staticFile(GB, { handedOff: true }));
    await expect(bw.flushBandwidth()).resolves.toBeUndefined();
    expect(mockWarn).toHaveBeenCalledTimes(1);
    expect(mockWarn.mock.calls[0][0]).toMatch(/could not reach Redis/);
    // Not retried while the failed read is fresh.
    expect(mockRedis.get).toHaveBeenCalledTimes(1);

    jest.setSystemTime(Date.now() + 60_000);
    bw.isOverDailyLimit('p1');
    await settle();
    expect(mockWarn).toHaveBeenCalledTimes(2);
  });

  it('counts the bytes a streamed response sends, keeping its status and headers', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('abc'));
        controller.enqueue(new TextEncoder().encode('defgh'));
        controller.close();
      },
    });
    const headers = new Headers({ 'content-type': 'text/plain' });
    headers.append('set-cookie', 'a=1');
    headers.append('set-cookie', 'b=2');
    const metered = bw.meterResponse('p1', get(), new NextResponse(body, { status: 201, headers }));

    expect(metered.status).toBe(201);
    expect(metered.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    expect(await metered.text()).toBe('abcdefgh');
    await bw.flushBandwidth();
    expect(mockStore.get(KEY)).toBe(8);
  });

  it('does not count HEAD, 304 or an empty body, and never sends the size header on', async () => {
    const responses = [
      bw.meterResponse('p1', get({}, 'HEAD'), staticFile(100)),
      bw.meterResponse('p1', get(), staticFile(100, { status: 304 })),
      bw.meterResponse('p1', get({}, 'HEAD'), new NextResponse('app')),
      bw.meterResponse('p1', get(), new NextResponse(null, { status: 204 })),
    ];
    await bw.flushBandwidth();
    expect(mockRedis.pipeline).not.toHaveBeenCalled();
    for (const res of responses) expect(res.headers.has(STATIC_SIZE_HEADER)).toBe(false);
  });

  it('lets the edge send a file only when what it sends is certain, while the cap is on', () => {
    const cases: Array<[Record<string, string>, boolean]> = [
      [{}, true],
      [{ range: 'bytes=0-99' }, true],
      [{ range: 'bytes=900-' }, true],
      [{ range: 'bytes=-50' }, true],
      [{ 'if-none-match': '"v1"' }, true],
      // Next sends these itself, counting each byte.
      [{ range: 'bytes=0-1,5-6' }, false],
      [{ range: 'bytes=+0-' }, false],
      [{ range: 'bytes=0 - 99' }, false],
      [{ range: 'bytes=0-99999999999999999999' }, false],
      [{ range: 'items=0-99' }, false],
      [{ range: 'bytes=0-99', 'if-range': '"v1"' }, false],
    ];
    expect(cases.map(([headers]) => bw.mayHandOff(get(headers)))).toEqual(cases.map(([, expected]) => expected));
    mockConfig.SITE_BANDWIDTH_GB_PER_DAY = 0;
    expect(bw.mayHandOff(get({ range: 'bytes=0-1,5-6' }))).toBe(true);
  });

  it('counts a file handed to the edge by what the edge sends for its range', async () => {
    const cases: Array<[Record<string, string>, number | undefined]> = [
      [{}, 1000],
      [{ range: 'bytes=0-99' }, 100],
      [{ range: 'bytes=900-' }, 100],
      [{ range: 'bytes=-50' }, 50],
      [{ range: 'bytes=0-4999' }, 1000],
      [{ range: 'bytes=-5000' }, 1000],
      // The edge answers these with a 416 and none of the file.
      [{ range: 'bytes=1000-' }, undefined],
      [{ range: 'bytes=9-5' }, undefined],
      // The edge answers these itself, often with a bodiless 304 or 412: never counted, so they can't spend the cap.
      [{ 'if-none-match': '"v1"' }, undefined],
      [{ 'if-modified-since': 'Thu, 01 Jan 2099 00:00:00 GMT' }, undefined],
      [{ 'if-match': '"other"' }, undefined],
      [{ 'if-unmodified-since': 'Thu, 01 Jan 1970 00:00:00 GMT' }, undefined],
    ];
    cases.forEach(([headers], i) => bw.meterResponse(`s${i}`, get(headers), staticFile(1000, { handedOff: true })));
    await bw.flushBandwidth();
    cases.forEach(([headers, expected], i) =>
      expect([headers, mockStore.get(`bw:s${i}:20261130`)]).toEqual([headers, expected]));
  });

  it('counts a file Next sends itself by the bytes read, so a client that hangs up early pays only for those', async () => {
    /** A 1000-byte file in ten chunks, made only as they are read. */
    const streamedFile = () => {
      let chunks = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (chunks++ === 10) controller.close();
          else controller.enqueue(new Uint8Array(100));
        },
      });
      return new NextResponse(body, { headers: { [STATIC_SIZE_HEADER]: '1000' } });
    };
    // Next ignores Range and If-Modified-Since and sends the whole file.
    const whole = bw.meterResponse('s1', get({ range: 'bytes=0-99', 'if-modified-since': 'Thu, 01 Jan 2099 00:00:00 GMT' }), streamedFile());
    expect((await whole.arrayBuffer()).byteLength).toBe(1000);
    const reader = bw.meterResponse('s2', get(), streamedFile()).body?.getReader();
    await reader?.read();
    await reader?.cancel();
    await bw.flushBandwidth();
    expect(mockStore.get('bw:s1:20261130')).toBe(1000);
    expect(mockStore.get('bw:s2:20261130')).toBeLessThan(1000);
  });
});

describe('proxy route with the bandwidth cap', () => {
  const realFetch = global.fetch;
  const upstream = jest.fn();

  beforeAll(() => { global.fetch = upstream as unknown as typeof fetch; });
  afterAll(() => { global.fetch = realFetch; });

  const open = async () => {
    const { GET } = await import('@/app/api/proxy/[slug]/[[...path]]/route');
    return GET(new NextRequest('https://shop.app.test/', { headers: { host: 'shop.app.test' } }), {
      params: Promise.resolve({ slug: 'shop', path: [] }),
    });
  };

  it.each(['STATIC_FILES', 'CONTAINER'])('answers 429 until midnight UTC for a %s site over its cap', async (servingMethod) => {
    findFirst.mockResolvedValue({
      containerPort: 4123,
      servingMethod,
      projectId: 'p1',
      project: { id: 'p1', isPrivate: false, userId: 'u1', cohortId: null, user: { suspendedAt: null } },
    });
    mockStore.set(KEY, GB);
    bw.isOverDailyLimit('p1');
    await settle();

    const res = await open();
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('43200');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await res.text();
    expect(html).toContain('This site has reached its daily bandwidth limit. It will be back tomorrow (UTC).');
    expect(html).toContain('<span class="d">4</span>\n    <span class="d">2</span>\n    <span class="d">9</span>');
    expect(upstream).not.toHaveBeenCalled();
  });

  it('hands a static file to the edge only when what it sends can be counted', async () => {
    findFirst.mockResolvedValue({
      containerPort: null,
      servingMethod: 'STATIC_FILES',
      projectId: 'p1',
      project: { id: 'p1', isPrivate: false, userId: 'u1', cohortId: null, user: { suspendedAt: null } },
    });
    const token = 'edge-token-0123456789abcdef';
    mockConfig.INTERNAL_EDGE_TOKEN = token;
    const serve = jest.spyOn(await import('@/lib/static-serve'), 'serveStaticFile').mockResolvedValue(null);
    const { GET } = await import('@/app/api/proxy/[slug]/[[...path]]/route');
    try {
      const requests: Array<Record<string, string>> = [{}, { range: 'bytes=0-99' }, { range: 'bytes=0-1,5-6' }, { range: 'bytes=0-99', 'if-range': '"v1"' }];
      for (const headers of requests) {
        await GET(new NextRequest('https://shop.app.test/', { headers: { host: 'shop.app.test', 'x-entrify-static-edge': token, ...headers } }), {
          params: Promise.resolve({ slug: 'shop', path: [] }),
        });
      }
    } finally {
      mockConfig.INTERNAL_EDGE_TOKEN = undefined;
    }
    expect(serve.mock.calls.map(([, , opts]) => opts?.edgeRoot)).toEqual(['/srv/static-sites', '/srv/static-sites', undefined, undefined]);
  });

  it("counts a container site's body, whatever size the app claims", async () => {
    findFirst.mockResolvedValue({
      containerPort: 4123,
      servingMethod: 'CONTAINER',
      projectId: 'p1',
      project: { id: 'p1', isPrivate: false, userId: 'u1', cohortId: null, user: { suspendedAt: null } },
    });
    upstream.mockResolvedValue(new Response('hello', { headers: { [STATIC_SIZE_HEADER]: '0' } }));

    const res = await open();
    expect(res.status).toBe(200);
    expect(res.headers.has(STATIC_SIZE_HEADER)).toBe(false);
    expect(await res.text()).toBe('hello');
    await bw.flushBandwidth();
    expect(mockStore.get(KEY)).toBe(5);
  });
});

describe('bandwidthToday', () => {
  it('reads every site\'s count for today, largest first, and leaves out other days', async () => {
    mockStore.set('bw:small:20261130', 10);
    mockStore.set('bw:big:20261130', 5_000);
    mockStore.set('bw:mid:20261130', 300);
    mockStore.set('bw:big:20261129', 9_999_999);
    await expect(bw.bandwidthToday()).resolves.toEqual([
      { projectId: 'big', bytes: 5_000 },
      { projectId: 'mid', bytes: 300 },
      { projectId: 'small', bytes: 10 },
    ]);
    expect(mockRedis.scan).toHaveBeenCalledTimes(2);
    await expect(bw.bandwidthToday(1)).resolves.toEqual([{ projectId: 'big', bytes: 5_000 }]);
  });

  it('gives up once the scan runs past its time budget, rather than scanning on after the page stopped waiting', async () => {
    mockStore.set('bw:a:20261130', 1);
    // A slow Redis: each SCAN call takes a second and there is always more to read.
    const slowScan = async (): Promise<[string, string[]]> => {
      jest.setSystemTime(Date.now() + 1_000);
      return ['7', []];
    };
    mockRedis.scan.mockImplementationOnce(slowScan).mockImplementationOnce(slowScan);
    await expect(bw.bandwidthToday()).rejects.toThrow('Bandwidth scan took over 1500 ms');
    expect(mockRedis.scan).toHaveBeenCalledTimes(2);
    expect(mockRedis.mget).not.toHaveBeenCalled();
  });

  it('answers an empty list without an MGET when no site has used any today', async () => {
    await expect(bw.bandwidthToday()).resolves.toEqual([]);
    expect(mockRedis.mget).not.toHaveBeenCalled();
  });
});
