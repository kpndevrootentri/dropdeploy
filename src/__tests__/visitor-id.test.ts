type VisitorId = typeof import('@/lib/visitor-id');

const store = new Map<string, string>();
const ttls = new Map<string, number>();
let failing = false;
const mockWarn = jest.fn();

/** Just enough of ioredis for set NX EX, get, expire and pipelines of them. */
const redis = {
  status: 'ready',
  async set(key: string, value: string, _ex: 'EX', ttl: number, nx: 'NX') {
    if (failing) throw new Error('ECONNREFUSED');
    if (nx && store.has(key)) return null;
    store.set(key, value);
    ttls.set(key, ttl);
    return 'OK';
  },
  async get(key: string) {
    if (failing) throw new Error('ECONNREFUSED');
    return store.get(key) ?? null;
  },
  async expire(key: string, ttl: number) {
    ttls.set(key, ttl);
    return 1;
  },
  pipeline() {
    const ops: (() => Promise<unknown>)[] = [];
    const p = {
      set: (...a: Parameters<typeof redis.set>) => (ops.push(() => redis.set(...a)), p),
      get: (key: string) => (ops.push(() => redis.get(key)), p),
      expire: (key: string, ttl: number) => (ops.push(() => redis.expire(key, ttl)), p),
      async exec() {
        if (failing) throw new Error('ECONNREFUSED');
        const out: [Error | null, unknown][] = [];
        for (const op of ops) out.push([null, await op()]);
        return out;
      },
    };
    return p;
  },
};

jest.mock('@/lib/redis', () => ({ getRedisConnection: () => redis, withRedisTimeout: <T>(p: Promise<T>) => p }));
jest.mock('@/lib/config', () => ({ getConfig: () => ({ GEOIP_DB_PATH: '/nonexistent/country.mmdb' }) }));
jest.mock('@/lib/logger', () => ({ createLogger: () => ({ warn: (...a: unknown[]) => mockWarn(...a) }) }));

let mod: VisitorId;
beforeEach(async () => {
  store.clear();
  ttls.clear();
  failing = false;
  redis.status = 'ready';
  jest.resetModules();
  mockWarn.mockClear();
  mod = await import('@/lib/visitor-id');
});

const at = (iso: string, ip = '198.51.100.7', projectId = 'p1') => ({ projectId, createdAt: new Date(iso), ip, ua: 'UA' });

it('gives one visitor one hash and one session a day, and a different hash on another day or site', async () => {
  const [a, b, otherIp, otherSite] = await mod.identifyVisitors([
    at('2026-12-20T10:00:00Z'), at('2026-12-20T10:05:00Z'), at('2026-12-20T10:06:00Z', '198.51.100.8'), at('2026-12-20T10:07:00Z', '198.51.100.7', 'p2'),
  ]);
  expect(a.visitorHash).toMatch(/^[0-9a-f]{16}$/);
  expect(b).toEqual(a);
  expect(otherIp.visitorHash).not.toBe(a.visitorHash);
  expect(otherSite.visitorHash).not.toBe(a.visitorHash);
  expect(otherIp.sessionId).not.toBe(a.sessionId);

  const [nextDay] = await mod.identifyVisitors([at('2026-12-21T00:01:00Z')]);
  expect(nextDay.visitorHash).not.toBe(a.visitorHash);

  // Salts last 48 h and sessions 30 min after the last view; nothing in Redis holds the IP.
  expect(ttls.get('analytics:salt:2026-12-20')).toBe(48 * 3600);
  expect(ttls.get(`analytics:session:p1:${a.visitorHash}`)).toBe(1800);
  expect([...store.keys(), ...store.values()].join()).not.toContain('198.51.100');
});

it('starts a new session once the old one expired', async () => {
  const [first] = await mod.identifyVisitors([at('2026-12-20T10:00:00Z')]);
  store.delete(`analytics:session:p1:${first.visitorHash}`);
  const [later] = await mod.identifyVisitors([at('2026-12-20T11:00:00Z')]);
  expect(later.visitorHash).toBe(first.visitorHash);
  expect(later.sessionId).not.toBe(first.sessionId);
});

it('leaves ids null when Redis fails, logs once, and recovers', async () => {
  failing = true;
  const down = await mod.identifyVisitors([at('2026-12-20T10:00:00Z')]);
  await mod.identifyVisitors([at('2026-12-20T10:01:00Z')]);
  expect(down).toEqual([{ visitorHash: null, sessionId: null, country: null }]);
  expect(mockWarn.mock.calls.filter(([m]) => String(m).includes('Redis'))).toHaveLength(1);

  failing = false;
  const [up] = await mod.identifyVisitors([at('2026-12-20T10:02:00Z')]);
  expect(up.visitorHash).toMatch(/^[0-9a-f]{16}$/);
  expect(up.sessionId).toEqual(expect.any(String));
});

it('sends nothing to Redis while it is not connected, hashing with salts it already has', async () => {
  const [before] = await mod.identifyVisitors([at('2026-12-20T10:00:00Z')]);
  redis.status = 'reconnecting';
  const set = jest.spyOn(redis, 'set');
  const get = jest.spyOn(redis, 'get');
  const pipeline = jest.spyOn(redis, 'pipeline');
  const [known, unknownDay] = await mod.identifyVisitors([at('2026-12-20T10:01:00Z'), at('2026-12-21T00:01:00Z')]);
  expect(known).toEqual({ visitorHash: before.visitorHash, sessionId: null, country: null });
  expect(unknownDay).toEqual({ visitorHash: null, sessionId: null, country: null });
  expect([set, get, pipeline].map((fn) => fn.mock.calls.length)).toEqual([0, 0, 0]);
  expect(mockWarn.mock.calls.filter(([m]) => String(m).includes('Redis'))).toHaveLength(1);
  [set, get, pipeline].forEach((fn) => fn.mockRestore());
});

it('leaves the country empty when the GeoIP file cannot be read, and says so once', async () => {
  await mod.identifyVisitors([at('2026-12-20T10:00:00Z')]);
  const [id] = await mod.identifyVisitors([at('2026-12-20T10:00:00Z')]);
  expect(id.country).toBeNull();
  expect(mockWarn.mock.calls.filter(([m]) => String(m).includes('GeoIP'))).toHaveLength(1);
});
