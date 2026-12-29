import { randomBytes } from 'crypto';
import { ConflictError, ServiceUnavailableError } from '@/lib/errors';
import { createLogger } from '@/lib/logger';
import { getRedisConnection, withRedisTimeout } from '@/lib/redis';

const log = createLogger('redis-lock');

// Deletes the key only while it still holds our token, so a lock that expired and was taken by another call is left alone.
const RELEASE_SCRIPT = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

/**
 * Runs `fn` while holding the Redis lock `key` for at most `ttlMs`. Throws ConflictError while
 * another call holds it, and ServiceUnavailableError when Redis cannot be reached: callers use
 * this where the lock is the only guard, so it fails closed rather than running unguarded.
 */
export async function withRedisLock<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const redis = getRedisConnection();
  const token = randomBytes(16).toString('hex');
  let acquired: string | null;
  try {
    acquired = await withRedisTimeout(redis.set(key, token, 'PX', ttlMs, 'NX'));
  } catch (err) {
    log.warn('Lock unavailable', { key, error: err instanceof Error ? err.message : String(err) });
    throw new ServiceUnavailableError();
  }
  if (acquired !== 'OK') throw new ConflictError('Another request is already doing this. Try again in a moment.');
  try {
    return await fn();
  } finally {
    // A failed release only means the key lives until its TTL.
    await withRedisTimeout(redis.eval(RELEASE_SCRIPT, 1, key, token)).catch((err) =>
      log.warn('Lock release failed', { key, error: err instanceof Error ? err.message : String(err) }));
  }
}
