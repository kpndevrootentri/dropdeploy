import { createHash } from 'crypto';
import type { Prisma } from '@prisma/client';

/**
 * Short-lived in-process memo for the tenant proxy route. A page load sends one
 * request per script, stylesheet and image; without this each repeats the slug
 * lookup, and on a private site the whole sign-in and access check.
 *
 * Results, unknown slugs included, are kept for PROXY_CACHE_TTL_MS, and requests that
 * arrive while a load runs share it. A load that throws is not kept. Anything that
 * changes where a slug routes or who may view it calls clearProxyCache() in this
 * process; changes made by the worker process show after at most PROXY_CACHE_TTL_MS,
 * which stays below the grace period a retired container keeps serving
 * (DockerService.retireLiveContainer).
 *
 * Same in-memory Map pattern as src/lib/domain-resolver.ts.
 */

export const PROXY_CACHE_TTL_MS = 2_000;
export const PROXY_CACHE_MAX_ENTRIES = 5_000;

const stores: { clear(): void }[] = [];

function memo<T>(): (key: string, load: () => Promise<T>) => Promise<T> {
  const entries = new Map<string, { value: Promise<T>; expiresAt: number }>();
  stores.push(entries);
  return (key, load) => {
    const hit = entries.get(key);
    if (hit && Date.now() < hit.expiresAt) return hit.value;
    entries.delete(key);
    // Map keeps insertion order, so the first key is the oldest.
    if (entries.size >= PROXY_CACHE_MAX_ENTRIES) entries.delete(entries.keys().next().value!);
    // Expires from the start too, so a load that hangs does not hold the key.
    const entry = { value: Promise.resolve(load()), expiresAt: Date.now() + PROXY_CACHE_TTL_MS };
    entries.set(key, entry);
    // A clear while it runs drops the entry, so a result read before the change is never kept.
    entry.value.then(
      () => { entry.expiresAt = Date.now() + PROXY_CACHE_TTL_MS; },
      () => { if (entries.get(key) === entry) entries.delete(key); },
    );
    return entry.value;
  };
}

/** What the proxy reads for a slug. Fixed here so every entry under a slug has this one shape. */
export const SITE_ROUTE_SELECT = {
  containerPort: true,
  servingMethod: true,
  projectId: true,
  project: { select: { id: true, analytics: true, isPrivate: true, userId: true, cohortId: true, stoppedAt: true, user: { select: { suspendedAt: true } } } },
} satisfies Prisma.DeploymentSelect;

export type SiteRoute = Prisma.DeploymentGetPayload<{ select: typeof SITE_ROUTE_SELECT }> | null;

/** The live deployment for a slug, or null when it has none. */
export const cachedSiteRoute = memo<SiteRoute>();

/** unverified: denied, but on the access list with an email not verified yet. */
type SiteAccess = { signedIn: boolean; authorized: boolean; unverified?: boolean };
type SiteProject = { id: string; userId: string; cohortId: string | null };

const siteAccess = memo<SiteAccess>();

/**
 * A private-site decision for one site-view token and project. The token is kept only as a hash.
 * The key holds the owner and batch the decision read, so a decision made from a route read
 * before a change is never served to a request that holds the changed route.
 */
export function cachedSiteAccess(token: string, project: SiteProject, load: () => Promise<SiteAccess>): Promise<SiteAccess> {
  const tokenHash = createHash('sha256').update(token).digest('base64url');
  return siteAccess(`${tokenHash}:${project.id}:${project.userId}:${project.cohortId ?? ''}`, load);
}

/** Drops every cached route and access decision in this process. */
export function clearProxyCache(): void {
  for (const store of stores) store.clear();
}
