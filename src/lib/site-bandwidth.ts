/**
 * Daily bandwidth cap per tenant site (SITE_BANDWIDTH_GB_PER_DAY, 0 = off).
 *
 * Every tenant byte leaves through this one server, and outbound traffic is billed.
 * Bytes are counted per UTC day in Redis under `bw:<projectId>:<yyyymmdd>`. No request
 * waits on Redis: counts are added up in memory and flushed every few seconds, and each
 * site's total is re-read in the background at most every 10 s. When Redis fails, sites
 * keep serving.
 */

import { NextResponse } from 'next/server';
import { getConfig } from '@/lib/config';
import { createLogger } from '@/lib/logger';
import { getRedisConnection } from '@/lib/redis';
import { STATIC_FILE_HEADER, STATIC_SIZE_HEADER } from '@/lib/static-serve';

const log = createLogger('site-bandwidth');

const FLUSH_MS = 5_000;
const READ_TTL_MS = 10_000;
const KEY_TTL_SECONDS = 2 * 24 * 60 * 60;
const ERROR_LOG_GAP_MS = 60_000;
/**
 * How long one bandwidth read may keep scanning. The keyspace is shared with the job queues, and the
 * admin page stops waiting at 2 s: a read past that throws instead of scanning on unseen.
 */
const SCAN_BUDGET_MS = 1_500;
/** One plain range, `bytes=a-b`, `bytes=a-` or `bytes=-n`, with numbers short enough that the edge never rejects them. */
const PLAIN_RANGE = /^bytes=(?:(\d{1,15})-(\d{0,15})|-(\d{1,15}))$/;
/** Headers the edge's file server answers with 304 or 412 and no body. */
const CONDITIONAL_HEADERS = ['if-none-match', 'if-modified-since', 'if-match', 'if-unmodified-since'];

/** Bytes counted here and not yet added in Redis, by key. */
const pending = new Map<string, number>();
/** Each key's total as Redis last reported it, and when. */
const totals = new Map<string, { bytes: number; at: number }>();
const reading = new Set<string>();
/** Keys whose site has been logged as over the cap. */
const warned = new Set<string>();
let today = '';
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let lastErrorLog = 0;

/** Each site's daily cap in bytes; 0 while the cap is off, and then nothing is counted. */
export function limitBytes(): number {
  return getConfig().SITE_BANDWIDTH_GB_PER_DAY * 1024 ** 3;
}

function keyFor(projectId: string): string {
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  if (day !== today) {
    today = day;
    totals.clear();
    warned.clear();
  }
  return `bw:${projectId}:${day}`;
}

function redisFailed(error: unknown): void {
  const now = Date.now();
  if (now - lastErrorLog < ERROR_LOG_GAP_MS) return;
  lastErrorLog = now;
  log.warn('Bandwidth counts could not reach Redis; sites keep serving', {
    error: error instanceof Error ? error.message : String(error),
  });
}

async function readTotal(key: string): Promise<void> {
  try {
    totals.set(key, { bytes: Number(await getRedisConnection().get(key)) || 0, at: Date.now() });
  } catch (error) {
    // Keep the last total, and wait out the TTL before asking again.
    totals.set(key, { bytes: totals.get(key)?.bytes ?? 0, at: Date.now() });
    redisFailed(error);
  } finally {
    reading.delete(key);
  }
}

/** The total as last read; a stale one is refreshed in the background. */
function knownTotal(key: string): number {
  const hit = totals.get(key);
  if ((!hit || Date.now() - hit.at >= READ_TTL_MS) && !reading.has(key)) {
    reading.add(key);
    void readTotal(key);
  }
  return hit?.bytes ?? 0;
}

/** Adds every count made since the last flush to Redis, in one round trip. */
export async function flushBandwidth(): Promise<void> {
  flushTimer = null;
  if (pending.size === 0) return;
  const batch = [...pending];
  pending.clear();
  try {
    const pipeline = getRedisConnection().pipeline();
    for (const [key, bytes] of batch) pipeline.incrby(key, bytes).expire(key, KEY_TTL_SECONDS);
    const results = (await pipeline.exec()) ?? [];
    results.forEach(([error, total], i) => {
      if (error) redisFailed(error);
      // INCRBY answers with the new total, so active sites need no separate read.
      else if (i % 2 === 0) totals.set(batch[i / 2][0], { bytes: Number(total), at: Date.now() });
    });
  } catch (error) {
    // Dropped, not retried: a command may have run before the error, and a retry would count it twice.
    redisFailed(error);
  }
}

function record(key: string, bytes: number): void {
  if (bytes <= 0) return;
  pending.set(key, (pending.get(key) ?? 0) + bytes);
  if (!flushTimer) {
    flushTimer = setTimeout(() => void flushBandwidth(), FLUSH_MS);
    flushTimer.unref?.();
  }
}

/** Today's bytes per site as Redis has them (up to a few seconds behind), largest first. */
export async function bandwidthToday(limit = 10): Promise<{ projectId: string; bytes: number }[]> {
  const redis = getRedisConnection();
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const keys: string[] = [];
  const giveUpAt = Date.now() + SCAN_BUDGET_MS;
  let cursor = '0';
  do {
    if (Date.now() > giveUpAt) throw new Error(`Bandwidth scan took over ${SCAN_BUDGET_MS} ms`);
    const [next, batch] = await redis.scan(cursor, 'MATCH', `bw:*:${day}`, 'COUNT', 1000);
    cursor = next;
    keys.push(...batch);
  } while (cursor !== '0');
  if (keys.length === 0) return [];
  const values = await redis.mget(keys);
  return keys
    .map((key, i) => ({ projectId: key.split(':')[1], bytes: Number(values[i] ?? 0) }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, limit);
}

/** Whether the site has used up today's bandwidth. Never waits on Redis. */
export function isOverDailyLimit(projectId: string): boolean {
  const limit = limitBytes();
  if (!limit) return false;
  const key = keyFor(projectId);
  const used = knownTotal(key) + (pending.get(key) ?? 0);
  if (used < limit) return false;
  if (!warned.has(key)) {
    warned.add(key);
    log.warn('Site reached its daily bandwidth limit', { projectId, bytes: used, limit });
  }
  return true;
}

/** Seconds until the next UTC midnight, when every site's count starts again. */
export function secondsUntilUtcMidnight(): number {
  const now = Date.now();
  const midnight = new Date(now);
  midnight.setUTCHours(24, 0, 0, 0);
  return Math.ceil((midnight.getTime() - now) / 1000);
}

/**
 * Whether the edge may send this request's static file. With the cap on, only when what it sends
 * is certain: no If-Range (whether that matches decides between part and whole file), and no Range
 * or one plain range. Next sends the rest itself and counts them byte by byte, so odd Range headers
 * can neither spend a site's cap nor slip past it.
 */
export function mayHandOff(request: Request): boolean {
  if (!limitBytes()) return true;
  const range = request.headers.get('range');
  return !request.headers.has('if-range') && (range === null || PLAIN_RANGE.test(range));
}

/**
 * Bytes of a `size`-byte file the edge sends for a request `mayHandOff` let through, as Go's
 * http.ServeContent (Caddy's file_server) answers it; a range past the end gets a 416 and none.
 * e.g. no Range → 1000, 'bytes=0-99' → 100, 'bytes=900-' → 100, 'bytes=-50' → 50, 'bytes=2000-' → 0.
 */
function edgeBytes(request: Request, size: number): number {
  const match = PLAIN_RANGE.exec(request.headers.get('range') ?? '');
  if (!match) return size;
  const [, from, to, suffix] = match;
  const start = suffix ? Math.max(0, size - Number(suffix)) : Number(from);
  const end = to ? Math.min(Number(to), size - 1) : size - 1;
  return Math.max(0, end - start + 1);
}

/**
 * Counts what `response` sends toward its site's bandwidth. A file handed off to the edge
 * counts what the edge will send for it, since Next never sees those bytes. Anything else
 * counts the bytes actually read, so a client that hangs up early is charged only for what
 * it got. HEAD and 304 send no body.
 */
export function meterResponse(projectId: string, request: Request, response: NextResponse): NextResponse {
  const fileSize = response.headers.get(STATIC_SIZE_HEADER);
  response.headers.delete(STATIC_SIZE_HEADER);
  if (!limitBytes() || request.method === 'HEAD' || response.status === 304) return response;
  const key = keyFor(projectId);
  if (fileSize !== null && response.headers.has(STATIC_FILE_HEADER)) {
    // The edge settles conditional requests itself, often with no body; counting them would let
    // anyone spend a site's cap with a few cheap 304s. ponytail: a non-matching validator gets the
    // whole file uncounted; mirror the edge's ETag and date checks here if that is ever abused.
    if (!CONDITIONAL_HEADERS.some((name) => request.headers.has(name))) record(key, edgeBytes(request, Number(fileSize)));
    return response;
  }
  if (!response.body) return response;
  const counted = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      record(key, chunk.byteLength);
      controller.enqueue(chunk);
    },
  }));
  return new NextResponse(counted, response);
}
