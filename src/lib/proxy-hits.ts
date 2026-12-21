/**
 * Page views for site analytics, written in batches.
 *
 * Hits wait in memory and go to the database in one createMany every few seconds, or as soon as a
 * batch fills, one write at a time. Scripts, styles, images, fonts and media are not counted, so the
 * numbers are page views. A failed write is logged and its batch dropped: analytics never holds up
 * or breaks a site. Visitor hashes, sessions and countries are added when a batch is written
 * (src/lib/visitor-id.ts), so no request waits on Redis or the GeoIP lookup.
 */

import type { Prisma } from '@prisma/client';
import { createLogger } from '@/lib/logger';
import { identifyVisitors } from '@/lib/visitor-id';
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
  /** What the visitor got: 502/504 when the app could not be reached, 499 when they left first. Null for page-script rows. */
  status: number | null;
  /** Milliseconds until the response headers were ready. */
  durationMs: number | null;
  browser?: string;
  os?: string;
  channel?: string;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  /** Rows from the page script (src/lib/site-events.ts); the proxy's own are views. */
  type?: 'view' | 'engagement' | 'event';
  eventName?: string;
  props?: Record<string, string>;
  engagedMs?: number;
  scrollPct?: number;
  /** Held in memory only, to hash into visitorHash when the batch is written; never saved. Left out for bots. */
  visitor?: { ip: string; ua: string };
}

const pending: Array<ProxyHitInput & { createdAt: Date }> = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushing: Promise<void> | null = null;
let dropped = 0;
/**
 * Every hit dropped since this process started, for the admin pipeline card. Kept on globalThis, like
 * the Prisma client, so the proxy route that drops hits and the admin route that reads them share it.
 */
const dropTally = ((globalThis as unknown as { proxyHitsDropped?: { total: number } }).proxyHitsDropped ??= { total: 0 });

export function droppedProxyHits(): number {
  return dropTally.total;
}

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
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const rows: Prisma.ProxyHitCreateManyInput[] = batch.map(({ visitor, ...row }) => row);
      const seen = batch.flatMap((hit, i) => (hit.visitor ? [i] : []));
      // Skipped when nothing needs it, so a batch of bots is written without waiting.
      const ids = !seen.length ? [] : await identifyVisitors(seen.map((i) => ({ ...batch[i].visitor!, projectId: batch[i].projectId, createdAt: batch[i].createdAt })));
      seen.forEach((i, n) => Object.assign(rows[i], ids[n]));
      await proxyHitRepository.createMany(rows);
    } catch (error) {
      dropTally.total += batch.length;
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
    dropTally.total++;
    return;
  }
  // The user agent is cut: a header can be ~16 KB and up to MAX_PENDING hits wait in memory.
  const visitor = hit.visitor && { ip: hit.visitor.ip, ua: hit.visitor.ua.slice(0, 512) };
  pending.push({ ...hit, ...(visitor && { visitor }), createdAt: new Date() });
  if (pending.length >= BATCH_SIZE) void flushProxyHits();
  else scheduleFlush();
}
