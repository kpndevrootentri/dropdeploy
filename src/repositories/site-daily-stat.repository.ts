import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { visitsOnly } from '@/repositories/proxy-hit.repository';

/** One site's totals for one UTC day (YYYY-MM-DD). */
export interface DailyTotals { date: string; views: number; visitors: number; sessions: number; bounces: number }
export interface TrafficSpike { slug: string; views: number; average: number }
export interface ErrorSite { slug: string; views: number; errors: number }

/**
 * Per site and UTC day from `from` up to `to` (days, YYYY-MM-DD): human page views, the day's distinct
 * visitors, sessions and single-view sessions, counted as siteSummary counts them. A session that runs
 * past midnight counts on both days.
 */
function totalsFromHits(from: string, to: string | undefined, projectId?: string): Prisma.Sql {
  return Prisma.sql`
    WITH v AS (
      SELECT project_id, created_at::date AS day, visitor_hash, session_id FROM proxy_hits
      WHERE created_at >= ${from}::timestamp
        ${to === undefined ? Prisma.empty : Prisma.sql`AND created_at < ${to}::timestamp`}
        ${projectId === undefined ? Prisma.empty : Prisma.sql`AND project_id = ${projectId}`}
        AND type = 'view' AND device IS DISTINCT FROM 'bot' AND ${visitsOnly()}),
    s AS (SELECT project_id, day, COUNT(*) AS n FROM v WHERE session_id IS NOT NULL GROUP BY project_id, day, session_id)
    SELECT project_id, day, d.views, d.visitors, COALESCE(t.sessions, 0)::int AS sessions, COALESCE(t.bounces, 0)::int AS bounces
    FROM (SELECT project_id, day, COUNT(*)::int AS views, COUNT(DISTINCT visitor_hash)::int AS visitors FROM v GROUP BY 1, 2) d
    LEFT JOIN (SELECT project_id, day, COUNT(*)::int AS sessions, COUNT(*) FILTER (WHERE n = 1)::int AS bounces FROM s GROUP BY 1, 2) t
      USING (project_id, day)`;
}

export interface ISiteDailyStatRepository {
  /** Writes every site's totals for the days from `from` up to `to` from proxy_hits, replacing rows already there. Returns rows written. */
  rollup(from: string, to: string): Promise<number>;
  /** The newest day stored, or null when none is. */
  latestDay(): Promise<string | null>;
  /** One site's oldest stored day, or null. */
  oldestDay(projectId: string): Promise<string | null>;
  /** One site's stored days from `from` up to `to`; days without views have no row. */
  stored(projectId: string, from: string, to: string): Promise<DailyTotals[]>;
  /** The same numbers counted live from proxy_hits, from `from` on. */
  live(projectId: string, from: string): Promise<DailyTotals[]>;
  deleteBefore(day: string): Promise<number>;
  /**
   * Sites whose views on `day` were over 200 and over 5 times their daily average of the 14 days before.
   * A site needs views at least 7 days before `day`, so a new site's launch is not a spike.
   */
  spikes(day: string): Promise<TrafficSpike[]>;
  /**
   * Sites with at least 50 recorded page loads on `day`, over 20% of them 5xx. Reads proxy_hits
   * (status is not rolled up); every load counts, as on the site health card.
   */
  errorSites(day: string, next: string): Promise<ErrorSite[]>;
}

export class SiteDailyStatRepository implements ISiteDailyStatRepository {
  async rollup(from: string, to: string): Promise<number> {
    return prisma.$executeRaw`
      INSERT INTO site_daily_stats (project_id, day, views, visitors, sessions, bounces)
      ${totalsFromHits(from, to)}
      ON CONFLICT (project_id, day) DO UPDATE SET views = EXCLUDED.views, visitors = EXCLUDED.visitors,
        sessions = EXCLUDED.sessions, bounces = EXCLUDED.bounces`;
  }

  async latestDay(): Promise<string | null> {
    const [row] = await prisma.$queryRaw<{ day: string | null }[]>`SELECT to_char(MAX(day), 'YYYY-MM-DD') AS day FROM site_daily_stats`;
    return row?.day ?? null;
  }

  async oldestDay(projectId: string): Promise<string | null> {
    const [row] = await prisma.$queryRaw<{ day: string | null }[]>`
      SELECT to_char(MIN(day), 'YYYY-MM-DD') AS day FROM site_daily_stats WHERE project_id = ${projectId}`;
    return row?.day ?? null;
  }

  async stored(projectId: string, from: string, to: string): Promise<DailyTotals[]> {
    return prisma.$queryRaw<DailyTotals[]>`
      SELECT to_char(day, 'YYYY-MM-DD') AS date, views, visitors, sessions, bounces FROM site_daily_stats
      WHERE project_id = ${projectId} AND day >= ${from}::date AND day < ${to}::date ORDER BY day`;
  }

  async live(projectId: string, from: string): Promise<DailyTotals[]> {
    return prisma.$queryRaw<DailyTotals[]>`
      SELECT to_char(day, 'YYYY-MM-DD') AS date, views, visitors, sessions, bounces
      FROM (${totalsFromHits(from, undefined, projectId)}) t ORDER BY day`;
  }

  async deleteBefore(day: string): Promise<number> {
    return prisma.$executeRaw`DELETE FROM site_daily_stats WHERE day < ${day}::date`;
  }

  async spikes(day: string): Promise<TrafficSpike[]> {
    return prisma.$queryRaw<TrafficSpike[]>`
      SELECT p.slug, y.views, (h.total / 14.0)::float8 AS average
      FROM site_daily_stats y JOIN projects p ON p.id = y.project_id
      JOIN (
        SELECT project_id, SUM(views) AS total, MIN(day) AS first FROM site_daily_stats
        WHERE day >= ${day}::date - 14 AND day < ${day}::date GROUP BY project_id
      ) h ON h.project_id = y.project_id
      WHERE y.day = ${day}::date AND y.views > 200 AND y.views > 5 * h.total / 14.0
        AND h.first <= ${day}::date - 7
      ORDER BY y.views DESC`;
  }

  async errorSites(day: string, next: string): Promise<ErrorSite[]> {
    return prisma.$queryRaw<ErrorSite[]>`
      SELECT p.slug, COUNT(*)::int AS views, COUNT(*) FILTER (WHERE h.status >= 500)::int AS errors
      FROM proxy_hits h JOIN projects p ON p.id = h.project_id
      WHERE h.created_at >= ${day}::timestamp AND h.created_at < ${next}::timestamp
        AND h.status IS NOT NULL AND h.type = 'view'
      GROUP BY p.id HAVING COUNT(*) >= 50 AND COUNT(*) FILTER (WHERE h.status >= 500) > 0.2 * COUNT(*)
      ORDER BY errors DESC`;
  }
}

export const siteDailyStatRepository = new SiteDailyStatRepository();
