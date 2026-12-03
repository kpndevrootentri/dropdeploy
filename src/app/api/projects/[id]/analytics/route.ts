import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { projectService } from '@/services/project';
import { prisma } from '@/lib/prisma';
import { proxyHitRepository, VISITS } from '@/repositories/proxy-hit.repository';
import { handleApiError } from '@/lib/api-error';
import { platformSettingsService } from '@/services/platform-settings/platform-settings.service';

/**
 * GET /api/projects/:id/analytics
 * Returns aggregated deployment stats for the project.
 * No auth except ownership — no sensitive data exposed.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const { id } = await params;
    await projectService.getById(id, session.userId);

    const now = new Date();
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    // Traffic: 14 daily slots, counted in SQL from the first slot's midnight so no hit falls outside them
    const hitDayMap = new Map<string, number>();
    for (let i = 13; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      hitDayMap.set(d.toISOString().slice(0, 10), 0);
    }
    const [firstHitDay] = hitDayMap.keys();

    const [total, deployedCount, failedCount, latestDeployed, recentDeployments, totalHits, hitsThisWeek, hitRows, deviceRows, settings] =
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
        prisma.proxyHit.count({ where: { projectId: id, ...VISITS } }),
        prisma.proxyHit.count({ where: { projectId: id, createdAt: { gte: weekAgo }, ...VISITS } }),
        proxyHitRepository.countByDay(firstHitDay, id),
        prisma.proxyHit.groupBy({
          by: ['device'],
          where: { projectId: id, ...VISITS },
          _count: { _all: true },
        }),
        platformSettingsService.get(),
      ]);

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

    for (const { date, count } of hitRows) {
      if (hitDayMap.has(date)) hitDayMap.set(date, count);
    }
    const hitsByDay = Array.from(hitDayMap.entries()).map(([date, count]) => ({ date, count }));

    const deviceBreakdown = { mobile: 0, desktop: 0, bot: 0, unknown: 0 };
    for (const row of deviceRows) {
      const key = (row.device ?? 'unknown') as keyof typeof deviceBreakdown;
      if (key in deviceBreakdown) deviceBreakdown[key] += row._count._all;
      else deviceBreakdown.unknown += row._count._all;
    }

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
        traffic: {
          totalHits,
          hitsThisWeek,
          hitsByDay,
          deviceBreakdown,
          // The worker deletes older hits, so totals cover this many days at most.
          retentionDays: settings.proxyHitRetentionDays,
        },
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
