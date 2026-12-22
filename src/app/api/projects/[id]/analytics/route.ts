import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { projectService } from '@/services/project';
import { prisma } from '@/lib/prisma';
import { proxyHitRepository, type TrafficSummary } from '@/repositories/proxy-hit.repository';
import { handleApiError } from '@/lib/api-error';
import { platformSettingsService } from '@/services/platform-settings/platform-settings.service';
import { lastDays, siteStatsService, sumTotals } from '@/services/analytics/site-stats.service';
import { analyticsDaysSchema } from '@/validators/analytics.validator';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The stat cards' numbers; ratios are null when there were no sessions. */
function stats(s: TrafficSummary) {
  return {
    visitors: s.visitors,
    views: s.views,
    sessions: s.sessions,
    pagesPerSession: s.sessions ? s.sessionViews / s.sessions : null,
    bounceRate: s.sessions ? s.bounces / s.sessions : null,
  };
}

/**
 * GET /api/projects/:id/analytics?days=1|7|30|90|180|365
 * Deployment stats for the project, and its visitors over the last `days` UTC days (default 7) with the
 * same numbers for the range before. Past the hit retention, 180 and 365 come from the daily totals once
 * they reach back (the lists and health cover the retained days only); other ranges are capped to it. Owner only.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const { id } = await params;
    const project = await projectService.getById(id, session.userId);
    const requestedDays = analyticsDaysSchema.parse(req.nextUrl.searchParams.get('days') ?? undefined);

    const now = new Date();
    const weekAgo = new Date(now.getTime() - 7 * DAY_MS);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * DAY_MS);

    const [total, deployedCount, failedCount, latestDeployed, recentDeployments, settings, historyRanges] =
      await Promise.all([
        prisma.deployment.count({ where: { projectId: id } }),
        prisma.deployment.count({ where: { projectId: id, status: 'DEPLOYED' } }),
        prisma.deployment.count({ where: { projectId: id, status: 'FAILED' } }),
        prisma.deployment.findFirst({
          where: { projectId: id, status: 'DEPLOYED' },
          orderBy: { completedAt: 'desc' },
          select: { completedAt: true },
        }),
        prisma.deployment.findMany({
          where: { projectId: id, createdAt: { gte: thirtyDaysAgo } },
          select: { status: true, createdAt: true, startedAt: true, completedAt: true },
          orderBy: { createdAt: 'asc' },
        }),
        platformSettingsService.get(),
        siteStatsService.historyRanges(id, now),
      ]);

    // Whole UTC days from the first day's midnight, today included so far.
    // Past the retention only the ranges the stored totals reach back for (180/365); others are capped to it.
    const fromTotals = requestedDays > settings.proxyHitRetentionDays && historyRanges.includes(requestedDays);
    const days = fromTotals ? requestedDays : Math.max(1, Math.min(requestedDays, settings.proxyHitRetentionDays));
    const dayList = lastDays(days, now);
    const since = dayList[0];
    const listSince = fromTotals ? lastDays(settings.proxyHitRetentionDays, now)[0] : since;
    // The range before ends as far into its last day as now is into today, so a partial today compares fairly.
    const prevFrom = new Date(Date.parse(since) - days * DAY_MS).toISOString();
    const prevTo = new Date(now.getTime() - days * DAY_MS).toISOString();
    const [hitSummary, previous, breakdownRows, health, totals, deploys] = await Promise.all([
      fromTotals ? null : proxyHitRepository.siteSummary(id, since),
      // Hits past the retention window may be deleted already, which would read as fake growth.
      2 * days <= settings.proxyHitRetentionDays ? proxyHitRepository.siteSummary(id, prevFrom, prevTo) : null,
      proxyHitRepository.siteBreakdowns(id, listSince),
      proxyHitRepository.siteHealthOf(id, listSince),
      fromTotals ? siteStatsService.daily(id, days, settings.proxyHitRetentionDays, now) : null,
      // Deploy markers for the views chart.
      prisma.deployment.findMany({
        where: { projectId: id, status: 'DEPLOYED', completedAt: { gte: new Date(since) } },
        select: { completedAt: true },
        orderBy: { completedAt: 'asc' },
      }),
    ]);
    const summary = hitSummary ?? sumTotals(totals ?? []);
    const breakdowns: Record<string, { key: string | null; count: number }[]> = {};
    for (const { kind, key, count } of breakdownRows) (breakdowns[kind] ??= []).push({ key, count });
    const viewsOn = new Map(totals ? totals.map((row) => [row.date, row.views]) : (breakdowns.day ?? []).map((row) => [row.key, row.count]));
    delete breakdowns.day;

    const terminalCount = deployedCount + failedCount;
    const successRate = terminalCount > 0 ? deployedCount / terminalCount : null;
    const deploysThisWeek = recentDeployments.filter((d) => d.createdAt >= weekAgo).length;

    // Average build time for successful builds in last 30 days
    const finishedBuilds = recentDeployments.filter(
      (d) => d.status === 'DEPLOYED' && d.startedAt && d.completedAt
    );
    const avgBuildMs =
      finishedBuilds.length > 0
        ? finishedBuilds.reduce(
            (acc, d) => acc + (d.completedAt!.getTime() - d.startedAt!.getTime()),
            0
          ) / finishedBuilds.length
        : null;

    // How long the project has been live (since last successful deploy completed)
    const liveSinceMs =
      latestDeployed?.completedAt != null
        ? now.getTime() - latestDeployed.completedAt.getTime()
        : null;

    // Deploy frequency: slot last 14 calendar days into buckets
    const dayMap = new Map<string, { total: number; succeeded: number; failed: number }>();
    for (let i = 13; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      dayMap.set(d.toISOString().slice(0, 10), { total: 0, succeeded: 0, failed: 0 });
    }
    for (const d of recentDeployments) {
      const key = d.createdAt.toISOString().slice(0, 10);
      const bucket = dayMap.get(key);
      if (bucket) {
        bucket.total++;
        if (d.status === 'DEPLOYED') bucket.succeeded++;
        if (d.status === 'FAILED') bucket.failed++;
      }
    }
    const deploysByDay = Array.from(dayMap.entries()).map(([date, counts]) => ({
      date,
      ...counts,
    }));

    // Last 15 terminal builds (oldest→newest) for trend chart
    const recentBuildTimes = recentDeployments
      .filter(
        (d) =>
          (d.status === 'DEPLOYED' || d.status === 'FAILED') && d.startedAt && d.completedAt
      )
      .slice(-15)
      .map((d) => ({
        createdAt: d.createdAt.toISOString(),
        durationMs: d.completedAt!.getTime() - d.startedAt!.getTime(),
        status: d.status,
      }));

    return NextResponse.json({
      success: true,
      data: {
        totalDeployments: total,
        deploysThisWeek,
        successRate,
        avgBuildMs,
        liveSinceMs,
        deploysByDay,
        recentBuildTimes,
        visitors: {
          mode: project.analytics,
          days,
          // The worker deletes older hits; longer ranges read the daily totals.
          retentionDays: settings.proxyHitRetentionDays,
          historyRanges,
          summary: stats(summary),
          previous: previous && stats(previous),
          viewsByDay: dayList.map((date) => ({ date, count: viewsOn.get(date) ?? 0 })),
          deploys: deploys.map((d) => d.completedAt!.toISOString()),
          breakdowns,
          health: { ...health, errorRate: health.views ? health.errors / health.views : null },
        },
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
