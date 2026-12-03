import {
  cachedSiteAccess,
  cachedSiteRoute as siteRoute,
  clearProxyCache,
  PROXY_CACHE_MAX_ENTRIES,
  PROXY_CACHE_TTL_MS,
} from '@/lib/proxy-cache';

// The memo never looks inside a value, so plain strings and numbers keep these cases short.
const cachedSiteRoute = siteRoute as unknown as <T>(slug: string, load: () => Promise<T>) => Promise<T>;

const ALLOW = { signedIn: true, authorized: true };
const P1 = { id: 'p1', userId: 'owner', cohortId: 'c1' };

describe('proxy cache', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    clearProxyCache();
  });
  afterEach(() => jest.useRealTimers());

  it('answers from memory until the TTL passes, then loads again', async () => {
    const load = jest.fn().mockResolvedValueOnce('v1').mockResolvedValueOnce('v2');
    expect(await cachedSiteRoute('shop', load)).toBe('v1');
    jest.advanceTimersByTime(PROXY_CACHE_TTL_MS - 1);
    expect(await cachedSiteRoute('shop', load)).toBe('v1');
    jest.advanceTimersByTime(1);
    expect(await cachedSiteRoute('shop', load)).toBe('v2');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('remembers an unknown slug too', async () => {
    const load = jest.fn().mockResolvedValue(null);
    expect(await cachedSiteRoute('nope', load)).toBeNull();
    expect(await cachedSiteRoute('nope', load)).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('never keeps a failed load', async () => {
    const load = jest.fn().mockRejectedValueOnce(new Error('db down')).mockResolvedValueOnce('v1');
    await expect(cachedSiteRoute('shop', load)).rejects.toThrow('db down');
    expect(await cachedSiteRoute('shop', load)).toBe('v1');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('lets requests that arrive while a load runs share it', async () => {
    const load = jest.fn(async () => 'v1');
    expect(await Promise.all([cachedSiteRoute('shop', load), cachedSiteRoute('shop', load)])).toEqual(['v1', 'v1']);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('starts a fresh load once a hung one is older than the TTL', async () => {
    void cachedSiteRoute('shop', () => new Promise<string>(() => {}));
    jest.advanceTimersByTime(PROXY_CACHE_TTL_MS);
    expect(await cachedSiteRoute('shop', async () => 'v1')).toBe('v1');
  });

  it('keeps one entry per slug', async () => {
    expect(await cachedSiteRoute('a', async () => 'A')).toBe('A');
    expect(await cachedSiteRoute('b', async () => 'B')).toBe('B');
    expect(await cachedSiteRoute('a', async () => 'other')).toBe('A');
  });

  it('drops the oldest entry once full', async () => {
    for (let i = 0; i < PROXY_CACHE_MAX_ENTRIES; i++) await cachedSiteRoute(`s${i}`, async () => i);
    await cachedSiteRoute('one-more', async () => -1);
    const load = jest.fn(async () => 0);
    expect(await cachedSiteRoute('s1', load)).toBe(1);
    expect(await cachedSiteRoute('one-more', load)).toBe(-1);
    expect(load).not.toHaveBeenCalled();
    await cachedSiteRoute('s0', load);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('forgets everything on clear, routes and access decisions alike', async () => {
    await cachedSiteRoute('shop', async () => 'v1');
    await cachedSiteAccess('tok', P1, async () => ALLOW);
    clearProxyCache();
    const route = jest.fn(async () => 'v2');
    const access = jest.fn(async () => ({ signedIn: true, authorized: false }));
    expect(await cachedSiteRoute('shop', route)).toBe('v2');
    expect(await cachedSiteAccess('tok', P1, access)).toEqual({ signedIn: true, authorized: false });
    expect(route).toHaveBeenCalledTimes(1);
    expect(access).toHaveBeenCalledTimes(1);
  });

  it('does not store what a load read before a clear that landed while it ran', async () => {
    let finish!: (value: string) => void;
    const pending = cachedSiteRoute('shop', () => new Promise<string>((resolve) => { finish = resolve; }));
    clearProxyCache();
    finish('before the change');
    expect(await pending).toBe('before the change');
    expect(await cachedSiteRoute('shop', async () => 'after the change')).toBe('after the change');
  });

  it('keeps access decisions per token and per project', async () => {
    const load = jest.fn(async () => ALLOW);
    await cachedSiteAccess('tok-a', P1, load);
    await cachedSiteAccess('tok-a', P1, load);
    expect(load).toHaveBeenCalledTimes(1);
    await cachedSiteAccess('tok-b', P1, load);
    await cachedSiteAccess('tok-a', { ...P1, id: 'p2' }, load);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('keys an access decision on the owner and batch it was made for', async () => {
    const load = jest.fn(async () => ALLOW);
    await cachedSiteAccess('tok', P1, load);
    await cachedSiteAccess('tok', { ...P1, userId: 'new-owner' }, load);
    await cachedSiteAccess('tok', { ...P1, cohortId: null }, load);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('expires an access decision with the same TTL', async () => {
    const load = jest.fn().mockResolvedValueOnce(ALLOW).mockResolvedValueOnce({ signedIn: false, authorized: false });
    await cachedSiteAccess('tok', P1, load);
    jest.advanceTimersByTime(PROXY_CACHE_TTL_MS);
    expect(await cachedSiteAccess('tok', P1, load)).toEqual({ signedIn: false, authorized: false });
  });
});
