import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { projectService } from '@/services/project';
import { handleApiError } from '@/lib/api-error';
import { csvResponse } from '@/lib/csv';
import { platformSettingsService } from '@/services/platform-settings/platform-settings.service';
import { siteStatsService } from '@/services/analytics/site-stats.service';
import { analyticsDaysSchema } from '@/validators/analytics.validator';

/**
 * GET /api/projects/:id/analytics/export?days=1|7|30|90|180|365
 * The site's human page views per UTC day as CSV, oldest first, today so far included. Owner only.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const { id } = await params;
    const project = await projectService.getById(id, session.userId);
    const days = analyticsDaysSchema.parse(req.nextUrl.searchParams.get('days') ?? undefined);
    const { proxyHitRetentionDays } = await platformSettingsService.get();
    const rows = await siteStatsService.daily(id, days, proxyHitRetentionDays);
    return csvResponse(
      `${project.slug}-analytics-${days}d`,
      ['date', 'views', 'visitors', 'sessions', 'bounces', 'bounce_rate'],
      rows.map((r) => [r.date, r.views, r.visitors, r.sessions, r.bounces, r.sessions ? (r.bounces / r.sessions).toFixed(3) : '']),
    );
  } catch (error) {
    return handleApiError(error);
  }
}
