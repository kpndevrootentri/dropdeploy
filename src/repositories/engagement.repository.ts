import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { visitsOnly } from '@/repositories/proxy-hit.repository';

/** Active time and scroll depth from the page script, against the views and sessions they belong to. */
export interface EngagementSummary {
  views: number;
  sessions: number;
  /** Sessions with 2+ views, 10 s+ of active time or an event. */
  engagedSessions: number;
  /** Active time and views in sessions that sent any active time, so a page without the script does not dilute it. */
  activeMs: number;
  engagedViews: number;
  /** The deepest scroll of each page in each session, averaged. */
  avgScrollPct: number | null;
}
export interface PageActiveTime { path: string; activeMs: number; samples: number }
export interface EventCount { name: string; count: number; sessions: number }
export interface GoalCount { goal: string; sessions: number }

/** A path as a goal compares it: /about, /about/, /about.html and /about/index.html are one page. */
const goalPath = (column: Prisma.Sql) => Prisma.sql`regexp_replace(${column}, '(/index)?(\\.html?)?/*$', '')`;

export interface IEngagementRepository {
  summary(projectId: string, sinceDay: string): Promise<EngagementSummary>;
  /** The 10 pages with the most active time. */
  topPagesByActiveTime(projectId: string, sinceDay: string): Promise<PageActiveTime[]>;
  /** The 20 most sent custom events. */
  events(projectId: string, sinceDay: string): Promise<EventCount[]>;
  /** Sessions reaching each goal: a path ("/thanks") is a view of it, anything else an event of that name. */
  goals(projectId: string, sinceDay: string, goals: string[]): Promise<GoalCount[]>;
  /** Distinct sessions with a row since `since` (an ISO time). */
  liveSessions(projectId: string, since: string): Promise<number>;
}

/** One site's rows by people from `sinceDay` on: views (as counted everywhere), engagement and events. */
function siteRows(projectId: string, sinceDay: string): Prisma.Sql {
  return Prisma.sql`SELECT session_id, type, path, event_name, engaged_ms, scroll_pct FROM proxy_hits
    WHERE project_id = ${projectId} AND created_at >= ${sinceDay}::timestamp AND device IS DISTINCT FROM 'bot'
      AND (type <> 'view' OR ${visitsOnly()})`;
}

export class EngagementRepository implements IEngagementRepository {
  async summary(projectId: string, sinceDay: string): Promise<EngagementSummary> {
    const [row] = await prisma.$queryRaw<EngagementSummary[]>`
      WITH h AS (${siteRows(projectId, sinceDay)}),
        s AS (SELECT COUNT(*) FILTER (WHERE type = 'view') AS views, COALESCE(SUM(engaged_ms), 0) AS active,
          COUNT(*) FILTER (WHERE type = 'event') AS events, COUNT(*) FILTER (WHERE type = 'engagement') AS engagements
          FROM h WHERE session_id IS NOT NULL GROUP BY session_id
          -- Only sessions with a view count, so the rates share a base with the visits.
          HAVING COUNT(*) FILTER (WHERE type = 'view') > 0),
        d AS (SELECT MAX(scroll_pct) AS depth FROM h WHERE type = 'engagement' GROUP BY session_id, path)
      SELECT (SELECT COUNT(*) FROM h WHERE type = 'view')::int AS views,
        (SELECT COUNT(*) FROM s)::int AS sessions,
        (SELECT COUNT(*) FROM s WHERE views >= 2 OR active >= 10000 OR events > 0)::int AS "engagedSessions",
        (SELECT COALESCE(SUM(active), 0) FROM s WHERE engagements > 0)::float8 AS "activeMs",
        (SELECT COALESCE(SUM(views), 0) FROM s WHERE engagements > 0)::int AS "engagedViews",
        (SELECT AVG(depth) FROM d)::float8 AS "avgScrollPct"`;
    return row;
  }

  async topPagesByActiveTime(projectId: string, sinceDay: string): Promise<PageActiveTime[]> {
    return prisma.$queryRaw<PageActiveTime[]>`
      WITH h AS (${siteRows(projectId, sinceDay)})
      SELECT path, SUM(engaged_ms)::float8 AS "activeMs", COUNT(*)::int AS samples
      FROM h WHERE type = 'engagement' GROUP BY path ORDER BY 2 DESC, path LIMIT 10`;
  }

  async events(projectId: string, sinceDay: string): Promise<EventCount[]> {
    return prisma.$queryRaw<EventCount[]>`
      WITH h AS (${siteRows(projectId, sinceDay)})
      SELECT event_name AS name, COUNT(*)::int AS count, COUNT(DISTINCT session_id)::int AS sessions
      FROM h WHERE type = 'event' AND event_name IS NOT NULL GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 20`;
  }

  async goals(projectId: string, sinceDay: string, goals: string[]): Promise<GoalCount[]> {
    if (!goals.length) return [];
    return prisma.$queryRaw<GoalCount[]>`
      WITH h AS (${siteRows(projectId, sinceDay)})
      SELECT g.goal, COUNT(DISTINCT h.session_id)::int AS sessions
      FROM unnest(${goals}::text[]) AS g(goal)
      LEFT JOIN h ON h.session_id IS NOT NULL AND (
        (g.goal LIKE '/%' AND h.type = 'view' AND ${goalPath(Prisma.sql`h.path`)} = ${goalPath(Prisma.sql`g.goal`)})
        OR (g.goal NOT LIKE '/%' AND h.type = 'event' AND h.event_name = g.goal))
      GROUP BY g.goal`;
  }

  async liveSessions(projectId: string, since: string): Promise<number> {
    const [row] = await prisma.$queryRaw<{ count: number }[]>`
      SELECT COUNT(DISTINCT session_id)::int AS count FROM proxy_hits
      WHERE project_id = ${projectId} AND created_at >= ${since}::timestamp`;
    return row?.count ?? 0;
  }
}

export const engagementRepository = new EngagementRepository();
