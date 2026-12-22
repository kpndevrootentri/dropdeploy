import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';

/** Rows per delete, so one statement never holds its locks on the table for long. */
export const PROXY_HIT_DELETE_BATCH = 5_000;

/**
 * What the proxy records itself when the app never answered (502, 504) or the visitor left first
 * (499). These rows feed site health but are not visits, so every visit count leaves them out.
 * An app's own 502 or 504 is left out too: to the visitor it looked the same.
 */
const NOT_VISITS = [499, 502, 504];

/**
 * Prisma filter for hits that count as visits. Rows from before status was recorded count; the page
 * script's engagement and event rows (src/lib/site-events.ts) are not views.
 */
export const VISITS: Prisma.ProxyHitWhereInput = { type: 'view', OR: [{ status: null }, { status: { notIn: NOT_VISITS } }] };

/** The same filter for raw SQL, on `column`: a fixed column name, qualified when the query joins. */
export function visitsOnly(column: 'status' | 'h.status' = 'status'): Prisma.Sql {
  const col = Prisma.raw(column);
  const type = Prisma.raw(column.replace('status', 'type'));
  return Prisma.sql`(${type} = 'view' AND (${col} IS NULL OR ${col} NOT IN (${Prisma.join(NOT_VISITS)})))`;
}

/** Page loads with a recorded status: how many, how many failed (5xx), and the 95th percentile wait. */
export interface SiteHealth { views: number; errors: number; p95Ms: number | null }
export interface SiteHealthRow extends SiteHealth { id: string; name: string; email: string }

/** One site's human page views in a range. Visitors add up each day's distinct visitors. */
export interface TrafficSummary { views: number; visitors: number; sessions: number; sessionViews: number; bounces: number }
/** Rows of siteBreakdowns: `kind` names the list, `key` the item (a day for kind "day"). */
export interface BreakdownRow { kind: string; key: string | null; count: number }

/**
 * Human page views of one site from `from` (a day, or an ISO time) up to `to`: bots and loads that
 * were not visits are left out. Times are cast to timestamp, which reads them as UTC (see countByDay).
 */
function siteViews(projectId: string, from: string, to?: string): Prisma.Sql {
  return Prisma.sql`project_id = ${projectId} AND created_at >= ${from}::timestamp
    ${to === undefined ? Prisma.empty : Prisma.sql`AND created_at < ${to}::timestamp`}
    AND type = 'view' AND device IS DISTINCT FROM 'bot' AND ${visitsOnly()}`;
}

/** Top 10 of each list for siteBreakdowns. v: views, e: each session's first view, x: its last. */
const BREAKDOWNS: [kind: string, query: string][] = [
  ['pages', 'SELECT path AS key, COUNT(*) AS n FROM v GROUP BY 1'],
  ['entryPages', 'SELECT path AS key, COUNT(*) AS n FROM e GROUP BY 1'],
  ['exitPages', 'SELECT path AS key, COUNT(*) AS n FROM x GROUP BY 1'],
  ['channels', 'SELECT channel AS key, COUNT(*) AS n FROM e WHERE channel IS NOT NULL GROUP BY 1'],
  ['referrers', "SELECT referer AS key, COUNT(*) AS n FROM e WHERE referer IS NOT NULL AND channel <> 'direct' GROUP BY 1"],
  ['campaigns', 'SELECT utm_campaign AS key, COUNT(*) AS n FROM e WHERE utm_campaign IS NOT NULL GROUP BY 1'],
  ['countries', 'SELECT country AS key, COUNT(*) AS n FROM v WHERE country IS NOT NULL GROUP BY 1'],
  ['devices', 'SELECT device AS key, COUNT(*) AS n FROM v GROUP BY 1'],
  ['browsers', 'SELECT browser AS key, COUNT(*) AS n FROM v WHERE browser IS NOT NULL GROUP BY 1'],
  ['os', 'SELECT os AS key, COUNT(*) AS n FROM v WHERE os IS NOT NULL GROUP BY 1'],
  ['notFound', 'SELECT path AS key, COUNT(*) AS n FROM v WHERE status = 404 GROUP BY 1'],
];

/** Every site's page views from `sinceDay` on, bots included: they are told apart by device = 'bot'. */
function platformViews(sinceDay: string, prefix: '' | 'h.' = ''): Prisma.Sql {
  const col = (name: string) => Prisma.raw(prefix + name);
  return Prisma.sql`${col('created_at')} >= ${sinceDay}::timestamp AND ${col('type')} = 'view'
    AND ${visitsOnly(prefix ? 'h.status' : 'status')}`;
}

export interface VisitorDay { date: string; visitors: number; sessions: number; views: number; bots: number }

export interface IProxyHitRepository {
  /** One insert. Rows of a project deleted since they were recorded are skipped. */
  createMany(rows: Prisma.ProxyHitCreateManyInput[]): Promise<void>;
  /** Hits per UTC day from `sinceDay` (YYYY-MM-DD) on, for one project or all; days with no hits are left out. */
  countByDay(sinceDay: string, projectId?: string): Promise<{ date: string; count: number }[]>;
  /**
   * The 10 hosts that sent the most hits from `sinceDay` on, null for hits with no referrer.
   * A site's own pages (its subdomain under `baseDomain` or its custom domains) are left out.
   */
  topReferrers(sinceDay: string, baseDomain: string): Promise<{ host: string | null; count: number }[]>;
  /** The 10 most-hit paths from `sinceDay` on, with their site. */
  topPages(sinceDay: string): Promise<{ name: string; slug: string; path: string; count: number }[]>;
  /** Site health from `sinceDay` on, for every site together and for the 10 worst: most failures, then slowest. */
  siteHealth(sinceDay: string): Promise<{ overall: SiteHealth; sites: SiteHealthRow[] }>;
  /** Views, visitors, sessions and single-view sessions of one site from `from` up to `to`. */
  siteSummary(projectId: string, from: string, to?: string): Promise<TrafficSummary>;
  /** Views per UTC day (kind "day") and the top 10 of each list in BREAKDOWNS, for one site from `sinceDay` on. */
  siteBreakdowns(projectId: string, sinceDay: string): Promise<BreakdownRow[]>;
  /** siteHealth for one site, every recorded load counted (bots and failed loads too). */
  siteHealthOf(projectId: string, sinceDay: string): Promise<SiteHealth>;
  /** Every site's distinct visitors and sessions (bots left out), page views and bot views per UTC day from `sinceDay` on. */
  visitorsByDay(sinceDay: string): Promise<VisitorDay[]>;
  /** The 10 sites with the most bot views from `sinceDay` on. */
  topBotSites(sinceDay: string): Promise<{ id: string; name: string; slug: string; count: number }[]>;
  /** Human views from `sinceDay` on across every site: the top 15 countries (kind "countries") and each channel (kind "channels"). */
  platformBreakdowns(sinceDay: string): Promise<BreakdownRow[]>;
  /** Rows written per UTC day from `sinceDay` on, of every kind: what the pipeline stored. */
  rowsByDay(sinceDay: string): Promise<{ date: string; count: number }[]>;
  /** proxy_hits on disk, indexes and TOAST included. */
  tableBytes(): Promise<number>;
  countOlderThan(cutoff: Date): Promise<number>;
  deleteOlderThan(cutoff: Date): Promise<number>;
}

export class ProxyHitRepository implements IProxyHitRepository {
  async createMany(rows: Prisma.ProxyHitCreateManyInput[]): Promise<void> {
    try {
      await prisma.proxyHit.createMany({ data: rows });
    } catch (err) {
      // P2003: a project deleted while its rows waited fails the whole insert, so keep the other projects' rows.
      if ((err as { code?: string })?.code !== 'P2003') throw err;
      const ids = [...new Set(rows.map((row) => row.projectId))];
      const live = new Set(
        (await prisma.project.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((p) => p.id),
      );
      await prisma.proxyHit.createMany({ data: rows.filter((row) => live.has(row.projectId)) });
    }
  }

  // Grouped in SQL: hits grow with tenant traffic, so loading each row would not scale.
  // created_at is a UTC timestamp without time zone, so to_char yields the UTC day.
  // The cutoff is a day string cast to timestamp: Prisma binds a JS Date as timestamptz,
  // which would shift the comparison by the DB session's TimeZone.
  async countByDay(sinceDay: string, projectId?: string): Promise<{ date: string; count: number }[]> {
    return prisma.$queryRaw<{ date: string; count: number }[]>`
      SELECT to_char(created_at, 'YYYY-MM-DD') AS date, COUNT(*)::int AS count
      FROM proxy_hits
      WHERE created_at >= ${sinceDay}::timestamp
        ${projectId === undefined ? Prisma.empty : Prisma.sql`AND project_id = ${projectId}`}
        AND ${visitsOnly()}
      GROUP BY 1`;
  }

  // New rows store only the lowercased referrer host (see the proxy route).
  // ponytail: rows written before that hold full URLs (parsed here) or junk (read as no referrer); drop the CASE once they age out of retention.
  async topReferrers(sinceDay: string, baseDomain: string): Promise<{ host: string | null; count: number }[]> {
    return prisma.$queryRaw<{ host: string | null; count: number }[]>`
      SELECT r.host, COUNT(*)::int AS count
      FROM (
        SELECT project_id, NULLIF(CASE WHEN referer ~* '^[a-z0-9.-]+$' THEN lower(referer)
          WHEN referer LIKE '%/%' THEN lower(split_part(split_part(referer, '/', 3), ':', 1)) END, '') AS host
        FROM proxy_hits WHERE created_at >= ${sinceDay}::timestamp AND ${visitsOnly()}
      ) r JOIN projects p ON p.id = r.project_id
      WHERE r.host IS NULL OR (
        r.host <> p.slug || '.' || ${baseDomain}
        AND NOT EXISTS (SELECT 1 FROM custom_domains c WHERE c.project_id = r.project_id AND c.hostname = r.host))
      GROUP BY r.host ORDER BY count DESC LIMIT 10`;
  }

  async topPages(sinceDay: string): Promise<{ name: string; slug: string; path: string; count: number }[]> {
    return prisma.$queryRaw<{ name: string; slug: string; path: string; count: number }[]>`
      SELECT p.name, p.slug, h.path, COUNT(*)::int AS count
      FROM proxy_hits h JOIN projects p ON p.id = h.project_id
      WHERE h.created_at >= ${sinceDay}::timestamp AND ${visitsOnly('h.status')}
      GROUP BY p.id, h.path ORDER BY count DESC LIMIT 10`;
  }

  // Rows from before status was recorded have none, and are left out rather than read as healthy.
  async siteHealth(sinceDay: string): Promise<{ overall: SiteHealth; sites: SiteHealthRow[] }> {
    const [overall, sites] = await Promise.all([
      prisma.$queryRaw<SiteHealth[]>`
        SELECT COUNT(*)::int AS views, COUNT(*) FILTER (WHERE status >= 500)::int AS errors,
          percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)::float8 AS "p95Ms"
        FROM proxy_hits WHERE created_at >= ${sinceDay}::timestamp AND status IS NOT NULL AND type = 'view'`,
      prisma.$queryRaw<SiteHealthRow[]>`
        SELECT p.id, p.name, u.email, COUNT(*)::int AS views,
          COUNT(*) FILTER (WHERE h.status >= 500)::int AS errors,
          percentile_cont(0.95) WITHIN GROUP (ORDER BY h.duration_ms)::float8 AS "p95Ms"
        FROM proxy_hits h JOIN projects p ON p.id = h.project_id JOIN users u ON u.id = p.user_id
        WHERE h.created_at >= ${sinceDay}::timestamp AND h.status IS NOT NULL AND h.type = 'view'
        GROUP BY p.id, u.email ORDER BY errors DESC, "p95Ms" DESC NULLS LAST LIMIT 10`,
    ]);
    return { overall: overall[0] ?? { views: 0, errors: 0, p95Ms: null }, sites };
  }

  async siteSummary(projectId: string, from: string, to?: string): Promise<TrafficSummary> {
    const [row] = await prisma.$queryRaw<TrafficSummary[]>`
      WITH v AS (SELECT created_at, visitor_hash, session_id FROM proxy_hits WHERE ${siteViews(projectId, from, to)}),
        s AS (SELECT COUNT(*) AS n FROM v WHERE session_id IS NOT NULL GROUP BY session_id)
      SELECT (SELECT COUNT(*) FROM v)::int AS views,
        (SELECT COALESCE(SUM(c), 0) FROM (SELECT COUNT(DISTINCT visitor_hash) AS c FROM v GROUP BY created_at::date) d)::int AS visitors,
        (SELECT COUNT(*) FROM s)::int AS sessions,
        (SELECT COALESCE(SUM(n), 0) FROM s)::int AS "sessionViews",
        (SELECT COUNT(*) FROM s WHERE n = 1)::int AS bounces`;
    return row;
  }

  async siteBreakdowns(projectId: string, sinceDay: string): Promise<BreakdownRow[]> {
    const lists = BREAKDOWNS.map(([kind, query]) =>
      Prisma.sql`(SELECT ${Prisma.raw(`'${kind}'::text`)} AS kind, key, n::int AS count FROM (${Prisma.raw(query)}) t ORDER BY n DESC, key LIMIT 10)`);
    return prisma.$queryRaw<BreakdownRow[]>`
      WITH v AS (SELECT * FROM proxy_hits WHERE ${siteViews(projectId, sinceDay)}),
        e AS (SELECT DISTINCT ON (session_id) * FROM v WHERE session_id IS NOT NULL ORDER BY session_id, created_at),
        x AS (SELECT DISTINCT ON (session_id) * FROM v WHERE session_id IS NOT NULL ORDER BY session_id, created_at DESC)
      SELECT 'day'::text AS kind, to_char(created_at, 'YYYY-MM-DD') AS key, COUNT(*)::int AS count FROM v GROUP BY 2
      UNION ALL ${Prisma.join(lists, ' UNION ALL ')}`;
  }

  async siteHealthOf(projectId: string, sinceDay: string): Promise<SiteHealth> {
    const [row] = await prisma.$queryRaw<SiteHealth[]>`
      SELECT COUNT(*)::int AS views, COUNT(*) FILTER (WHERE status >= 500)::int AS errors,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)::float8 AS "p95Ms"
      FROM proxy_hits WHERE project_id = ${projectId} AND created_at >= ${sinceDay}::timestamp
        AND status IS NOT NULL AND type = 'view'`;
    return row;
  }

  // visitor_hash already includes the project, so distinct hashes count each site's visitors apart.
  async visitorsByDay(sinceDay: string): Promise<VisitorDay[]> {
    // One scan for both the visitor chart and the bot share.
    return prisma.$queryRaw<VisitorDay[]>`
      SELECT to_char(created_at, 'YYYY-MM-DD') AS date,
        COUNT(DISTINCT visitor_hash) FILTER (WHERE device IS DISTINCT FROM 'bot')::int AS visitors,
        COUNT(DISTINCT session_id) FILTER (WHERE device IS DISTINCT FROM 'bot')::int AS sessions,
        COUNT(*)::int AS views, COUNT(*) FILTER (WHERE device = 'bot')::int AS bots
      FROM proxy_hits WHERE ${platformViews(sinceDay)}
      GROUP BY 1`;
  }

  async topBotSites(sinceDay: string): Promise<{ id: string; name: string; slug: string; count: number }[]> {
    return prisma.$queryRaw<{ id: string; name: string; slug: string; count: number }[]>`
      SELECT p.id, p.name, p.slug, COUNT(*)::int AS count
      FROM proxy_hits h JOIN projects p ON p.id = h.project_id
      WHERE ${platformViews(sinceDay, 'h.')} AND h.device = 'bot'
      GROUP BY p.id ORDER BY count DESC, p.name LIMIT 10`;
  }

  async platformBreakdowns(sinceDay: string): Promise<BreakdownRow[]> {
    return prisma.$queryRaw<BreakdownRow[]>`
      WITH v AS (SELECT country, channel FROM proxy_hits WHERE ${platformViews(sinceDay)} AND device IS DISTINCT FROM 'bot')
      (SELECT 'countries'::text AS kind, country AS key, COUNT(*)::int AS count FROM v
        WHERE country IS NOT NULL GROUP BY 2 ORDER BY 3 DESC, 2 LIMIT 15)
      UNION ALL
      (SELECT 'channels'::text, channel, COUNT(*)::int FROM v WHERE channel IS NOT NULL GROUP BY 2 ORDER BY 3 DESC)`;
  }

  async rowsByDay(sinceDay: string): Promise<{ date: string; count: number }[]> {
    return prisma.$queryRaw<{ date: string; count: number }[]>`
      SELECT to_char(created_at, 'YYYY-MM-DD') AS date, COUNT(*)::int AS count
      FROM proxy_hits WHERE created_at >= ${sinceDay}::timestamp GROUP BY 1`;
  }

  async tableBytes(): Promise<number> {
    // float8: Prisma returns a bigint as BigInt, which JSON cannot hold.
    const [row] = await prisma.$queryRaw<{ bytes: number }[]>`SELECT pg_total_relation_size('proxy_hits')::float8 AS bytes`;
    return row?.bytes ?? 0;
  }

  async countOlderThan(cutoff: Date): Promise<number> {
    return prisma.proxyHit.count({ where: { createdAt: { lt: cutoff } } });
  }

  /** Deletes in batches of PROXY_HIT_DELETE_BATCH until none older than the cutoff remain; returns the total. */
  async deleteOlderThan(cutoff: Date): Promise<number> {
    let total = 0;
    for (;;) {
      const rows = await prisma.proxyHit.findMany({
        where: { createdAt: { lt: cutoff } },
        // Oldest first walks the createdAt index, so each batch skips rows earlier batches deleted.
        orderBy: { createdAt: 'asc' },
        select: { id: true },
        take: PROXY_HIT_DELETE_BATCH,
      });
      if (rows.length > 0) {
        total += (await prisma.proxyHit.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } })).count;
      }
      if (rows.length < PROXY_HIT_DELETE_BATCH) return total;
    }
  }
}

export const proxyHitRepository = new ProxyHitRepository();
