/**
 * Who a batch of page views came from, without storing who they are.
 *
 * visitorHash is sha256 of a random salt for the UTC day, the project, the IP and the user agent:
 * it tells one day's visitors of one site apart, and nothing links it to another day or site once
 * the salt expires from Redis (48 h). sessionId is a random id Redis keeps per visitor for 30 minutes
 * after their last view. The IP is used only here, in memory, and for the country lookup.
 *
 * Runs when a batch is written, never on a request. When Redis fails, what it could not answer stays null.
 */

import { createHash, randomBytes } from 'crypto';
import { isIP } from 'net';
import maxmind, { type CountryResponse, type Reader } from 'maxmind';
import { getConfig } from '@/lib/config';
import { createLogger } from '@/lib/logger';
import { getRedisConnection, withRedisTimeout } from '@/lib/redis';

const log = createLogger('visitor-id');

const SALT_TTL_S = 48 * 60 * 60;
const SESSION_TTL_S = 30 * 60;

export interface VisitorSource { projectId: string; createdAt: Date; ip: string; ua: string }
export interface VisitorId { visitorHash: string | null; sessionId: string | null; country: string | null }

const salts = new Map<string, Promise<string>>();
/** Salts already read, by day, so hashing goes on while Redis is down. */
const knownSalts = new Map<string, string>();

function dailySalt(day: string): Promise<string> {
  let salt = salts.get(day);
  if (salt) return salt;
  salt = (async () => {
    const redis = getRedisConnection();
    const key = `analytics:salt:${day}`;
    // NX: every process (and a restart) agrees on the first salt written for the day.
    await withRedisTimeout(redis.set(key, randomBytes(32).toString('hex'), 'EX', SALT_TTL_S, 'NX'));
    const value = await withRedisTimeout(redis.get(key));
    if (!value) throw new Error('Salt missing right after it was set');
    knownSalts.set(day, value);
    if (knownSalts.size > 2) knownSalts.delete(knownSalts.keys().next().value!);
    return value;
  })();
  salts.set(day, salt);
  // A failure is retried at the next batch rather than cached.
  salt.catch(() => { if (salts.get(day) === salt) salts.delete(day); });
  // Only today and yesterday are ever asked for.
  if (salts.size > 2) salts.delete(salts.keys().next().value!);
  return salt;
}

let geo: Promise<Reader<CountryResponse> | null> | undefined;

function geoReader(): Promise<Reader<CountryResponse> | null> {
  geo ??= (async () => {
    const path = getConfig().GEOIP_DB_PATH;
    if (!path) return null;
    try {
      return await maxmind.open<CountryResponse>(path);
    } catch (error) {
      log.warn('GeoIP database could not be read; countries stay empty', {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  })();
  return geo;
}

async function countryOf(ip: string): Promise<string | null> {
  if (!isIP(ip)) return null;
  return (await geoReader())?.get(ip)?.country?.iso_code ?? null;
}

let redisDown = false;

const dayOf = (hit: VisitorSource) => hit.createdAt.toISOString().slice(0, 10);
const hashOf = (salt: string, hit: VisitorSource) =>
  createHash('sha256').update(`${salt}\0${hit.projectId}\0${hit.ip}\0${hit.ua}`).digest('hex').slice(0, 16);

function warnRedisDown(error: unknown): void {
  if (!redisDown) {
    log.warn('Visitor ids could not reach Redis; views are saved without them', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  redisDown = true;
}

/** Hashes and sessions for `hits`, in order. Never throws. */
export async function identifyVisitors(hits: VisitorSource[]): Promise<VisitorId[]> {
  const countries = await Promise.all(hits.map((hit) => countryOf(hit.ip).catch(() => null)));
  const ids: VisitorId[] = hits.map((_, i) => ({ visitorHash: null, sessionId: null, country: countries[i] }));
  if (!hits.length) return ids;
  const redis = getRedisConnection();
  if (redis.status !== 'ready') {
    // With maxRetriesPerRequest: null a command sent now waits in ioredis's offline queue until Redis is back.
    for (const [i, hit] of hits.entries()) {
      const salt = knownSalts.get(dayOf(hit));
      if (salt) ids[i].visitorHash = hashOf(salt, hit);
    }
    warnRedisDown(new Error(`Redis is ${redis.status}`));
    return ids;
  }
  try {
    for (const [i, hit] of hits.entries()) ids[i].visitorHash = hashOf(await dailySalt(dayOf(hit)), hit);
    // Per hit, in order: keep the visitor's session id (or start one), read it, and push its expiry out.
    const pipeline = redis.pipeline();
    for (const [i, hit] of hits.entries()) {
      const key = `analytics:session:${hit.projectId}:${ids[i].visitorHash}`;
      pipeline.set(key, randomBytes(8).toString('hex'), 'EX', SESSION_TTL_S, 'NX').get(key).expire(key, SESSION_TTL_S);
    }
    const replies = (await withRedisTimeout(pipeline.exec())) ?? [];
    for (const [i, id] of ids.entries()) {
      const [error, value] = replies[i * 3 + 1] ?? [];
      id.sessionId = !error && typeof value === 'string' ? value : null;
    }
    redisDown = false;
  } catch (error) {
    warnRedisDown(error);
    for (const id of ids) id.sessionId = null;
  }
  return ids;
}
