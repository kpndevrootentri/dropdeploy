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

/** Prisma filter for hits that count as visits. Rows from before status was recorded count. */
export const VISITS: Prisma.ProxyHitWhereInput = { OR: [{ status: null }, { status: { notIn: NOT_VISITS } }] };

/** The same filter for raw SQL, on `column`: a fixed column name, qualified when the query joins. */
export function visitsOnly(column: 'status' | 'h.status' = 'status'): Prisma.Sql {
  const col = Prisma.raw(column);
  return Prisma.sql`(${col} IS NULL OR ${col} NOT IN (${Prisma.join(NOT_VISITS)}))`;
}

/** Page loads with a recorded status: how many, how many failed (5xx), and the 95th percentile wait. */
export interface SiteHealth { views: number; errors: number; p95Ms: number | null }
export interface SiteHealthRow extends SiteHealth { id: string; name: string; email: string }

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
        FROM proxy_hits WHERE created_at >= ${sinceDay}::timestamp AND status IS NOT NULL`,
      prisma.$queryRaw<SiteHealthRow[]>`
        SELECT p.id, p.name, u.email, COUNT(*)::int AS views,
          COUNT(*) FILTER (WHERE h.status >= 500)::int AS errors,
          percentile_cont(0.95) WITHIN GROUP (ORDER BY h.duration_ms)::float8 AS "p95Ms"
        FROM proxy_hits h JOIN projects p ON p.id = h.project_id JOIN users u ON u.id = p.user_id
        WHERE h.created_at >= ${sinceDay}::timestamp AND h.status IS NOT NULL
        GROUP BY p.id, u.email ORDER BY errors DESC, "p95Ms" DESC NULLS LAST LIMIT 10`,
    ]);
    return { overall: overall[0] ?? { views: 0, errors: 0, p95Ms: null }, sites };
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
