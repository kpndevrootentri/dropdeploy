/**
 * Page views for site analytics, written in batches.
 *
 * Hits wait in memory and go to the database in one createMany every few seconds, or as soon as a
 * batch fills, one write at a time. Scripts, styles, images, fonts and media are not counted, so the
 * numbers are page views. A failed write is logged and its batch dropped: analytics never holds up
 * or breaks a site.
 */

import { createLogger } from '@/lib/logger';
import { proxyHitRepository } from '@/repositories/proxy-hit.repository';

const log = createLogger('proxy-hits');

const FLUSH_MS = 5_000;
const BATCH_SIZE = 500;
/** Hits held while writes fall behind; newer ones are dropped past this. */
const MAX_PENDING = 5_000;
const ASSET_PATH = /\.(?:m?js|css|map|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|eot|mp4|webm|mp3|wasm)$/i;

export interface ProxyHitInput {
  projectId: string;
  path: string;
  referer: string | null;
  device: string;
  /** What the visitor got: 502/504 when the app could not be reached, 499 when they left first. */
  status: number;
  /** Milliseconds until the response headers were ready. */
  durationMs: number;
}

const pending: Array<ProxyHitInput & { createdAt: Date }> = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushing: Promise<void> | null = null;
let dropped = 0;

function scheduleFlush(): void {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushProxyHits();
  }, FLUSH_MS);
  flushTimer.unref?.();
}

async function writeBatch(): Promise<void> {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  if (dropped) {
    log.warn('Analytics hits dropped while writes fell behind', { dropped });
    dropped = 0;
  }
  const batch = pending.splice(0, BATCH_SIZE);
  if (batch.length) {
    try {
      await proxyHitRepository.createMany(batch);
    } catch (error) {
      log.warn('Could not save analytics hits; dropped them', {
        count: batch.length,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (pending.length) scheduleFlush();
}

/** Writes the next batch of hits. A flush already running is returned instead of starting another. */
export function flushProxyHits(): Promise<void> {
  flushing ??= writeBatch().finally(() => {
    flushing = null;
  });
  return flushing;
}

/** Counts a page view. Never waits on the database. */
export function recordProxyHit(hit: ProxyHitInput): void {
  if (hit.path.startsWith('/_next') || ASSET_PATH.test(hit.path)) return;
  if (pending.length >= MAX_PENDING) {
    dropped++;
    return;
  }
  pending.push({ ...hit, createdAt: new Date() });
  if (pending.length >= BATCH_SIZE) void flushProxyHits();
  else scheduleFlush();
}
