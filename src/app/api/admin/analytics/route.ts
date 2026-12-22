import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getSession } from '@/lib/get-session';
import { requireContributor } from '@/lib/require-contributor';
import { prisma } from '@/lib/prisma';
import { proxyHitRepository, VISITS, visitsOnly } from '@/repositories/proxy-hit.repository';
import { handleApiError } from '@/lib/api-error';
import { platformSettingsService } from '@/services/platform-settings/platform-settings.service';
import { getConfig } from '@/lib/config';
import { withRedisTimeout } from '@/lib/redis';
import { bandwidthToday, limitBytes } from '@/lib/site-bandwidth';
import { createLogger } from '@/lib/logger';
import { droppedProxyHits } from '@/lib/proxy-hits';

const log = createLogger('admin-analytics');

/** The only ranges offered; anything else is rejected rather than run as an unbounded scan. */
const rangeSchema = z.enum(['7', '14', '30', '90']).default('14').transform(Number);

const DAY_MS = 24 * 60 * 60 * 1000;
/** The pipeline card shows rows written over this many days, whatever the range. */
const PIPELINE_DAYS = 14;

interface FunnelRow { signedUp: number; createdProject: number; wentLive: number; gotTraffic: number }

function bucketByDay(
  now: Date,
  dates: Date[],
  days: number,
): { date: string; count: number }[] {
  const map = new Map<string, number>();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    map.set(d.toISOString().slice(0, 10), 0);
  }
  for (const d of dates) {
    const key = d.toISOString().slice(0, 10);
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  return Array.from(map.entries()).map(([date, count]) => ({ date, count }));
}

/**
 * GET /api/admin/analytics?days=7|14|30|90
 * Platform-wide analytics for the admin panel. Contributor-only.
 * The per-day series, traffic, build and activation stats cover `days` (default 14), each with the
 * count for the range before it, though proxy hits only go back as far as the retention setting;
 * user, project, deploy and showcase totals stay all-time.
 */
export async function GET(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    requireContributor(session);

    const days = rangeSchema.parse(req.nextUrl.searchParams.get('days') ?? undefined);
    const now = new Date();
    const weekAgo = new Date(now.getTime() - 7 * DAY_MS);
    const since = new Date(now.getTime() - days * DAY_MS);
    const prevSince = new Date(since.getTime() - days * DAY_MS);
    // Hits are counted from the first bucket's midnight so the totals line up with the buckets.
    const hitDays = bucketByDay(now, [], days);
    const hitsSince = new Date(`${hitDays[0].date}T00:00:00.000Z`);
    const prevHitsSince = new Date(hitsSince.getTime() - days * DAY_MS);

    // A few small groups in turn rather than one Promise.all, so one page load leaves most of the DB pool free.
    const [totalUsers, newUsersThisWeek, recentUsers, totalProjects, newProjectsThisWeek] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { createdAt: { gte: weekAgo } } }),
      prisma.user.findMany({ where: { createdAt: { gte: since } }, select: { createdAt: true } }),
      prisma.project.count(),
      prisma.project.count({ where: { createdAt: { gte: weekAgo } } }),
    ]);

    const [projectsByType, recentProjects, totalDeployments, succeededDeployments, failedDeployments] = await Promise.all([
      prisma.project.groupBy({ by: ['type'], _count: { id: true }, orderBy: { _count: { id: 'desc' } } }),
      prisma.project.findMany({ where: { createdAt: { gte: since } }, select: { createdAt: true } }),
      prisma.deployment.count(),
      prisma.deployment.count({ where: { status: 'DEPLOYED' } }),
      prisma.deployment.count({ where: { status: 'FAILED' } }),
    ]);

    const [deploysThisWeek, recentDeployments, buildTimeRows, failuresByStep, settings] = await Promise.all([
      prisma.deployment.count({ where: { createdAt: { gte: weekAgo } } }),
      prisma.deployment.findMany({
        where: { createdAt: { gte: since } },
        select: { createdAt: true, status: true },
      }),
      // Real builds only: rollbacks reuse an image and uploads have no build, so both would drag the times down.
      prisma.$queryRaw<{ p50: number | null; p95: number | null; count: number }[]>`
        SELECT
          percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (d.completed_at - d.started_at))::float8) AS p50,
          percentile_cont(0.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (d.completed_at - d.started_at))::float8) AS p95,
          COUNT(*)::int AS count
        FROM deployments d JOIN projects p ON p.id = d.project_id
        WHERE d.status = 'DEPLOYED' AND d.started_at IS NOT NULL AND d.completed_at IS NOT NULL
          AND d.rollback_of_id IS NULL AND p.source::text NOT IN ('UPLOAD', 'TEMPLATE') AND d.created_at >= ${since}`,
      // Grouped by the step a build stopped at; failureReason is free text, too varied to group by.
      prisma.deployment.groupBy({
        by: ['buildStep'],
        where: { status: 'FAILED', createdAt: { gte: since } },
        _count: { id: true },
        orderBy: { _count: { id: 'desc' } },
      }),
      platformSettingsService.get(),
    ]);

    // The same counts for the range before this one, for the change shown on each stat card.
    const [prevUsers, prevProjects, prevDeployments] = await Promise.all([
      prisma.user.count({ where: { createdAt: { gte: prevSince, lt: since } } }),
      prisma.project.count({ where: { createdAt: { gte: prevSince, lt: since } } }),
      prisma.deployment.count({ where: { createdAt: { gte: prevSince, lt: since } } }),
    ]);

    const [prevHits, funnelRows, activeUsers] = await Promise.all([
      // Hits past the retention window may be pruned already, which would read as fake growth.
      2 * days <= settings.proxyHitRetentionDays
        // Ends at `since`, not the first bucket: the range runs to now, part way into today, so the
        // range before must be just as long or flat traffic would read as a drop.
        ? prisma.proxyHit.count({ where: { createdAt: { gte: prevHitsSince, lt: since }, ...VISITS } })
        : null,
      // Of the people who signed up in the range, how far each got. Built from the tables, not
      // platform events, so it counts every deploy path (dashboard, CLI, uploads).
      prisma.$queryRaw<FunnelRow[]>`
        SELECT
          COUNT(*)::int AS "signedUp",
          COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM projects p WHERE p.user_id = u.id))::int AS "createdProject",
          COUNT(*) FILTER (WHERE EXISTS (
            SELECT 1 FROM projects p JOIN deployments d ON d.project_id = p.id
            WHERE p.user_id = u.id AND d.status = 'DEPLOYED'))::int AS "wentLive",
          COUNT(*) FILTER (WHERE EXISTS (
            SELECT 1 FROM projects p JOIN proxy_hits h ON h.project_id = p.id
            WHERE p.user_id = u.id AND h.created_at >= ${hitDays[0].date}::timestamp
              AND h.type = 'view' AND h.device IS DISTINCT FROM 'bot' AND ${visitsOnly('h.status')}))::int AS "gotTraffic"
        FROM users u WHERE u.created_at >= ${since}`,
      // Owners, since a deployment does not record who started it.
      prisma.$queryRaw<{ count: number }[]>`
        SELECT COUNT(DISTINCT p.user_id)::int AS count
        FROM deployments d JOIN projects p ON p.id = d.project_id
        WHERE d.created_at >= ${since}`,
    ]);

    const [recentFailures, outcomesByType] = await Promise.all([
      prisma.deployment.findMany({
        where: { status: 'FAILED', createdAt: { gte: since } },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: {
          id: true,
          createdAt: true,
          buildStep: true,
          failureReason: true,
          project: { select: { id: true, name: true, user: { select: { email: true } } } },
        },
      }),
      // Which templates break: a type whose builds mostly fail points at the template, not the students.
      prisma.$queryRaw<{ type: string; succeeded: number; failed: number }[]>`
        SELECT p.type::text AS type,
          COUNT(*) FILTER (WHERE d.status = 'DEPLOYED')::int AS succeeded,
          COUNT(*) FILTER (WHERE d.status = 'FAILED')::int AS failed
        FROM deployments d JOIN projects p ON p.id = d.project_id
        WHERE d.status IN ('DEPLOYED', 'FAILED') AND d.created_at >= ${since}
        GROUP BY p.type ORDER BY failed DESC, succeeded DESC`,
    ]);

    const [hitRows, deviceRows, hitsByProject] = await Promise.all([
      proxyHitRepository.countByDay(hitDays[0].date),
      prisma.proxyHit.groupBy({ by: ['device'], where: { createdAt: { gte: hitsSince }, ...VISITS }, _count: { id: true } }),
      prisma.proxyHit.groupBy({
        by: ['projectId'],
        where: { createdAt: { gte: hitsSince }, ...VISITS },
        _count: { id: true },
        orderBy: { _count: { id: 'desc' } },
        take: 10,
      }),
    ]);

    const { BASE_DOMAIN } = getConfig();
    const capBytes = limitBytes();
    const [topReferrers, topPages, bandwidth] = await Promise.all([
      proxyHitRepository.topReferrers(hitDays[0].date, BASE_DOMAIN),
      proxyHitRepository.topPages(hitDays[0].date),
      // Counted only while the daily cap is on. A slow or down Redis leaves the rest of the page.
      capBytes > 0
        ? withRedisTimeout(bandwidthToday()).catch((error: unknown) => {
          log.warn('Could not read today\'s bandwidth', { error: String(error) });
          return null;
        })
        : null,
    ]);

    const [siteHealth, downCount, downNow] = await Promise.all([
      proxyHitRepository.siteHealth(hitDays[0].date),
      // Counted apart from the list, which stops at 20: a wide outage must not read as 20.
      prisma.project.count({ where: { unhealthySince: { not: null } } }),
      // Set by the worker's health sweep while a live container stops answering.
      prisma.project.findMany({
        where: { unhealthySince: { not: null } },
        orderBy: { unhealthySince: 'asc' },
        take: 20,
        select: { id: true, name: true, unhealthySince: true, healthReason: true, user: { select: { email: true } } },
      }),
    ]);

    const [showcaseAggregate, showcasePublished, topShowcases] = await Promise.all([
      prisma.projectShowcase.aggregate({ _count: { _all: true }, _sum: { viewCount: true } }),
      prisma.projectShowcase.count({ where: { isPublished: true } }),
      prisma.projectShowcase.findMany({
        where: { isPublished: true },
        orderBy: { viewCount: 'desc' },
        take: 5,
        select: { viewCount: true, project: { select: { name: true, slug: true } } },
      }),
    ]);

    const [visitorRows, botSites] = await Promise.all([
      proxyHitRepository.visitorsByDay(hitDays[0].date),
      proxyHitRepository.topBotSites(hitDays[0].date),
    ]);
    const pipelineDays = bucketByDay(now, [], PIPELINE_DAYS);
    const [breakdownRows, pipelineRows, tableBytes] = await Promise.all([
      proxyHitRepository.platformBreakdowns(hitDays[0].date),
      proxyHitRepository.rowsByDay(pipelineDays[0].date),
      proxyHitRepository.tableBytes(),
    ]);

    const topProjectRows = await prisma.project.findMany({
      where: { id: { in: [...hitsByProject, ...(bandwidth ?? [])].map((row) => row.projectId) } },
      select: { id: true, name: true, slug: true },
    });
    const topProjects = hitsByProject.map((h) => {
      const project = topProjectRows.find((p) => p.id === h.projectId);
      return { name: project?.name ?? '(deleted)', slug: project?.slug ?? '', hits: h._count?.id ?? 0 };
    });
    const buildTimes = buildTimeRows[0] ?? { p50: null, p95: null, count: 0 };
    const hitsByDay = hitDays.map((d) => ({ ...d, count: hitRows.find((h) => h.date === d.date)?.count ?? 0 }));

    // Deployment frequency by day
    const deployDayMap = new Map<string, { total: number; succeeded: number; failed: number }>();
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      deployDayMap.set(d.toISOString().slice(0, 10), { total: 0, succeeded: 0, failed: 0 });
    }
    for (const { createdAt, status } of recentDeployments) {
      const key = createdAt.toISOString().slice(0, 10);
      const bucket = deployDayMap.get(key);
      if (bucket) {
        bucket.total++;
        if (status === 'DEPLOYED') bucket.succeeded++;
        if (status === 'FAILED') bucket.failed++;
      }
    }

    const terminalCount = succeededDeployments + failedDeployments;

    const deviceBreakdown = { mobile: 0, desktop: 0, bot: 0, unknown: 0 };
    for (const row of deviceRows) {
      const key = (row.device ?? 'unknown') as keyof typeof deviceBreakdown;
      const n = row._count?.id ?? 0;
      if (key in deviceBreakdown) deviceBreakdown[key] += n;
      else deviceBreakdown.unknown += n;
    }

    return NextResponse.json({
      success: true,
      data: {
        range: days,
        users: {
          total: totalUsers,
          thisWeek: newUsersThisWeek,
          inRange: recentUsers.length,
          previous: prevUsers,
          byDay: bucketByDay(now, recentUsers.map((u) => u.createdAt), days),
        },
        projects: {
          total: totalProjects,
          thisWeek: newProjectsThisWeek,
          inRange: recentProjects.length,
          previous: prevProjects,
          byType: projectsByType.map((r) => ({ type: r.type, count: r._count?.id ?? 0 })),
          byDay: bucketByDay(now, recentProjects.map((p) => p.createdAt), days),
        },
        deployments: {
          total: totalDeployments,
          succeeded: succeededDeployments,
          failed: failedDeployments,
          thisWeek: deploysThisWeek,
          inRange: recentDeployments.length,
          previous: prevDeployments,
          successRate: terminalCount > 0 ? succeededDeployments / terminalCount : null,
          byDay: Array.from(deployDayMap.entries()).map(([date, counts]) => ({ date, ...counts })),
          buildTimes: { p50Seconds: buildTimes.p50, p95Seconds: buildTimes.p95, count: buildTimes.count },
          failuresByStep: failuresByStep.map((r) => ({ step: r.buildStep, count: r._count?.id ?? 0 })),
          recentFailures,
          outcomesByType,
        },
        traffic: {
          totalHits: hitsByDay.reduce((sum, d) => sum + d.count, 0),
          // Null when the range before this one reaches past the hit retention setting.
          previous: prevHits,
          // The last 7 buckets, so the week never exceeds the range total.
          hitsThisWeek: hitsByDay.slice(-7).reduce((sum, d) => sum + d.count, 0),
          byDay: hitsByDay,
          deviceBreakdown,
          topProjects,
          // The worker deletes older hits, so proxy totals cover this many days at most.
          retentionDays: settings.proxyHitRetentionDays,
          topReferrers,
          topPages,
          // Null while the daily cap is off (nothing is counted); sites is null when Redis did not answer.
          bandwidthToday: capBytes > 0
            ? {
              capBytes,
              sites: bandwidth?.map((usage) => {
                const project = topProjectRows.find((p) => p.id === usage.projectId);
                return { name: project?.name ?? '(deleted)', slug: project?.slug ?? '', bytes: usage.bytes };
              }) ?? null,
            }
            : null,
        },
        visitors: {
          byDay: hitDays.map(({ date }) => {
            const row = visitorRows.find((r) => r.date === date);
            return { date, visitors: row?.visitors ?? 0, sessions: row?.sessions ?? 0 };
          }),
          views: visitorRows.reduce((sum, r) => sum + r.views, 0),
          bots: visitorRows.reduce((sum, r) => sum + r.bots, 0),
          botSites,
          countries: breakdownRows.filter((r) => r.kind === 'countries').map(({ key, count }) => ({ key, count })),
          channels: breakdownRows.filter((r) => r.kind === 'channels').map(({ key, count }) => ({ key, count })),
          pipeline: {
            rowsByDay: pipelineDays.map(({ date }) => ({ date, count: pipelineRows.find((r) => r.date === date)?.count ?? 0 })),
            tableBytes,
            droppedSinceStart: droppedProxyHits(),
          },
        },
        health: {
          ...siteHealth,
          sites: siteHealth.sites.map(({ email, ...site }) => ({ ...site, user: { email } })),
          downCount,
          downNow,
        },
        showcase: {
          total: showcaseAggregate._count._all,
          published: showcasePublished,
          totalViews: showcaseAggregate._sum.viewCount ?? 0,
          topByViews: topShowcases.map((s) => ({
            name: s.project.name,
            slug: s.project.slug,
            viewCount: s.viewCount,
          })),
        },
        activation: {
          funnel: funnelRows[0] ?? { signedUp: 0, createdProject: 0, wentLive: 0, gotTraffic: 0 },
          activeUsers: activeUsers[0]?.count ?? 0,
        },
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
