/**
 * POST /_entrify/e on a tenant host: what the page script (src/lib/analytics-script.ts) sends.
 *
 * The site is the one the Host named, never anything in the body. Every request is answered 204,
 * recorded or not, so a page learns nothing from it. Rows are enriched like the proxy's own page
 * views (browser, OS, visitor hash, session, country) and go through the same batch writer.
 */

import { NextResponse, type NextRequest } from 'next/server';
import { isbot } from 'isbot';
import { z } from 'zod';
import { createLogger } from '@/lib/logger';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';
import { getRedisConnection, withRedisTimeout } from '@/lib/redis';
import { recordProxyHit } from '@/lib/proxy-hits';
import { secondsUntilUtcMidnight } from '@/lib/site-bandwidth';
import { browserOf, deviceOf, osOf, redactPath } from '@/lib/visitor-info';
import { platformSettingsService } from '@/services/platform-settings/platform-settings.service';

const log = createLogger('site-events');

const MAX_BODY_BYTES = 2048;
/** Script rows one site may record per UTC day; the proxy's own page views are not counted. */
export const DAILY_EVENT_CAP = 50_000;
/** Script rows one IP may record for one site per UTC day, so a single sender cannot use up the site's cap. */
export const DAILY_EVENT_CAP_PER_IP = 1_000;
/** Events and their prop keys: plain names only, as they are shown to the owner. */
export const EVENT_NAME = /^[A-Za-z0-9 _.:/-]{1,50}$/;

const pathSchema = z.string().startsWith('/').max(500);
const eventSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('view'), p: pathSchema }),
  z.object({
    t: z.literal('engagement'),
    p: pathSchema,
    a: z.number().int().min(0).max(30 * 60_000),
    s: z.number().int().min(0).max(100),
  }),
  z.object({
    t: z.literal('event'),
    p: pathSchema,
    n: z.string().regex(EVENT_NAME),
    d: z.record(z.string().regex(EVENT_NAME), z.string().max(100))
      .refine((props) => Object.keys(props).length <= 5).optional(),
  }),
]);

const cappedKey = (day: string) => `analytics:capped:${day}`;

/** The body as text, or null past `max` bytes: read in chunks, so a huge body is never held whole. */
async function readBody(request: NextRequest, max: number): Promise<string | null> {
  if (Number(request.headers.get('content-length') ?? 0) > max) return null;
  const reader = request.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Adds one to a counter that lives until the end of the UTC day; returns the new count. */
async function countToday(key: string): Promise<number> {
  const redis = getRedisConnection();
  const count = await withRedisTimeout(redis.incr(key));
  // The day is in the key, so a missed expiry costs memory, never a wrong count.
  if (count === 1) await withRedisTimeout(redis.expire(key, secondsUntilUtcMidnight() + 60));
  return count;
}

/**
 * Counts one row against the sender's and then the site's daily cap; false once either is used up.
 * Marks the site capped once, for the admin page.
 */
async function underDailyCap(projectId: string, ip: string): Promise<boolean> {
  const day = new Date().toISOString().slice(0, 10);
  if ((await countToday(`analytics:events:${day}:${projectId}:ip:${ip}`)) > DAILY_EVENT_CAP_PER_IP) return false;
  const count = await countToday(`analytics:events:${day}:${projectId}`);
  if (count === DAILY_EVENT_CAP + 1) {
    log.warn('Site reached its daily analytics event cap', { projectId, cap: DAILY_EVENT_CAP });
    await withRedisTimeout(getRedisConnection().multi().sadd(cappedKey(day), projectId).expire(cappedKey(day), 2 * 24 * 60 * 60).exec());
  }
  return count <= DAILY_EVENT_CAP;
}

/**
 * Whether the user agent claims a browser that sends Sec-Fetch-Site on every request
 * (Chromium 76+, Firefox 90+, Safari 16.4+). A post from one without it is forged.
 */
export function claimsFetchMetadata(ua: string): boolean {
  const chrome = /Chrome\/(\d+)/.exec(ua);
  if (chrome) return Number(chrome[1]) >= 76;
  const firefox = /Firefox\/(\d+)/.exec(ua);
  if (firefox) return Number(firefox[1]) >= 90;
  // Real user agents are short; the cap keeps a padded one from making this scan slow.
  const safari = /Version\/(\d+)\.(\d+).*Safari\//.exec(ua.slice(0, 512));
  if (safari) return Number(safari[1]) > 16 || (Number(safari[1]) === 16 && Number(safari[2]) >= 4);
  return false;
}

/** Sites whose script rows reached the cap today (UTC); null when Redis does not answer. */
export async function sitesCappedToday(): Promise<number | null> {
  try {
    return await withRedisTimeout(getRedisConnection().scard(cappedKey(new Date().toISOString().slice(0, 10))));
  } catch {
    return null;
  }
}

export async function collectSiteEvent(
  request: NextRequest,
  project: { id: string; analytics?: string },
): Promise<NextResponse> {
  const done = new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  const ua = request.headers.get('user-agent') ?? '';
  const fetchSite = request.headers.get('sec-fetch-site');
  if (!ua || isbot(ua) || (fetchSite !== null && fetchSite !== 'same-origin')) return done;
  if (fetchSite === null && claimsFetchMetadata(ua)) return done;
  if (project.analytics !== 'full') return done;

  const ip = getClientIp(request);
  if (checkRateLimit(`site-event:${project.id}:${ip}`, { windowMs: 60_000, max: 120 })) return done;

  const body = await readBody(request, MAX_BODY_BYTES);
  let parsed: z.infer<typeof eventSchema>;
  try {
    const result = eventSchema.safeParse(JSON.parse(body ?? ''));
    if (!result.success) return done;
    parsed = result.data;
  } catch {
    return done;
  }

  try {
    if (!(await platformSettingsService.get()).analyticsScript) return done;
    if (!(await underDailyCap(project.id, ip))) return done;
  } catch {
    // Without settings or Redis the cap cannot be checked, so nothing is recorded.
    return done;
  }

  recordProxyHit({
    projectId: project.id,
    path: redactPath(parsed.p),
    referer: null,
    device: deviceOf(ua),
    // Not page loads: kept out of the health numbers, which need a status.
    status: null,
    durationMs: null,
    browser: browserOf(ua),
    os: osOf(ua, request.headers.get('sec-ch-ua-platform')),
    type: parsed.t,
    ...(parsed.t === 'engagement' && { engagedMs: parsed.a, scrollPct: parsed.s }),
    ...(parsed.t === 'event' && { eventName: parsed.n, props: parsed.d && Object.keys(parsed.d).length ? parsed.d : undefined }),
    visitor: { ip, ua },
  });
  return done;
}
