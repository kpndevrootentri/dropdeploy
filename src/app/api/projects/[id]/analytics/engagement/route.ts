import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getSession } from '@/lib/get-session';
import { handleApiError } from '@/lib/api-error';
import { getDeployedProjectUrl } from '@/lib/project-url';
import { projectService } from '@/services/project';
import { platformSettingsService } from '@/services/platform-settings/platform-settings.service';
import { engagementRepository } from '@/repositories/engagement.repository';

const rangeSchema = z.enum(['1', '7', '30', '90']).default('7').transform(Number);

const DAY_MS = 24 * 60 * 60 * 1000;
const LIVE_WINDOW_MS = 5 * 60 * 1000;

/**
 * GET /api/projects/:id/analytics/engagement?days=1|7|30|90
 * What the page script measured over the last `days` UTC days (at most the retention period):
 * active time, scroll depth, engagement, custom events and goal conversions, plus visitors right now.
 * Owner only.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const { id } = await params;
    const project = await projectService.getById(id, session.userId);
    const settings = await platformSettingsService.get();
    const days = Math.max(1, Math.min(rangeSchema.parse(req.nextUrl.searchParams.get('days') ?? undefined), settings.proxyHitRetentionDays));
    const now = Date.now();
    const since = new Date(now - (days - 1) * DAY_MS).toISOString().slice(0, 10);

    const [summary, pages, events, goals, live] = await Promise.all([
      engagementRepository.summary(id, since),
      engagementRepository.topPagesByActiveTime(id, since),
      engagementRepository.events(id, since),
      engagementRepository.goals(id, since, project.analyticsGoals),
      engagementRepository.liveSessions(id, new Date(now - LIVE_WINDOW_MS).toISOString()),
    ]);
    const siteUrl = getDeployedProjectUrl(project.slug);
    const reached = new Map(goals.map((g) => [g.goal, g.sessions]));
    const rate = (n: number) => (summary.sessions ? n / summary.sessions : null);

    return NextResponse.json({
      success: true,
      data: {
        mode: project.analytics,
        scriptEnabled: settings.analyticsScript,
        // Without a scheme in production; the link needs one.
        siteUrl: siteUrl.includes('://') ? siteUrl : `https://${siteUrl}`,
        days,
        liveVisitors: live,
        // Over views in sessions that sent active time: views from pages without the script would dilute it.
        avgActiveMsPerView: summary.engagedViews ? summary.activeMs / summary.engagedViews : null,
        engagementRate: rate(summary.engagedSessions),
        avgScrollPct: summary.avgScrollPct,
        topPages: pages,
        events,
        goals: project.analyticsGoals.map((goal) => {
          const sessions = reached.get(goal) ?? 0;
          return { goal, sessions, conversionRate: rate(sessions) };
        }),
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
