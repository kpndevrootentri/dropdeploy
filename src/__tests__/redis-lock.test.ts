/** The collection quota's only guard: a Redis lock released only by its holder, refused when Redis is down. */
const mockRedis = { set: jest.fn(), eval: jest.fn() };
jest.mock('@/lib/redis', () => ({
  getRedisConnection: () => mockRedis,
  withRedisTimeout: <T>(p: Promise<T>) => p,
}));

import { withRedisLock } from '@/lib/redis-lock';
import { ConflictError, ServiceUnavailableError } from '@/lib/errors';

beforeEach(() => {
  jest.clearAllMocks();
  mockRedis.set.mockResolvedValue('OK');
  mockRedis.eval.mockResolvedValue(1);
});

describe('withRedisLock', () => {
  it('takes the key with NX and a TTL, runs fn, then deletes the key only if it still holds its token', async () => {
    await expect(withRedisLock('k', 30_000, async () => 'done')).resolves.toBe('done');
    const [key, token, px, ttl, nx] = mockRedis.set.mock.calls[0];
    expect([key, px, ttl, nx]).toEqual(['k', 'PX', 30_000, 'NX']);
    expect(mockRedis.eval).toHaveBeenCalledWith(expect.stringContaining("redis.call('get', KEYS[1]) == ARGV[1]"), 1, 'k', token);
  });

  it('releases the lock when fn throws, and survives a failed release', async () => {
    mockRedis.eval.mockRejectedValueOnce(new Error('gone'));
    await expect(withRedisLock('k', 1000, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(mockRedis.eval).toHaveBeenCalledTimes(1);
  });

  it('refuses with a conflict while another call holds the key, without running fn or releasing', async () => {
    mockRedis.set.mockResolvedValueOnce(null);
    const fn = jest.fn();
    await expect(withRedisLock('k', 1000, fn)).rejects.toThrow(ConflictError);
    expect(fn).not.toHaveBeenCalled();
    expect(mockRedis.eval).not.toHaveBeenCalled();
  });

  it('fails closed with a 503 when Redis cannot be reached', async () => {
    mockRedis.set.mockRejectedValueOnce(Object.assign(new Error('down'), { code: 'ECONNREFUSED' }));
    const fn = jest.fn();
    const err = await withRedisLock('k', 1000, fn).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableError);
    expect((err as ServiceUnavailableError).statusCode).toBe(503);
    expect(fn).not.toHaveBeenCalled();
  });
});
