import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { requireContributor } from '@/lib/require-contributor';
import { prisma } from '@/lib/prisma';
import { handleApiError } from '@/lib/api-error';
import { sitesCappedToday, DAILY_EVENT_CAP } from '@/lib/site-events';
import { platformSettingsService } from '@/services/platform-settings/platform-settings.service';

/**
 * GET /api/admin/analytics/script
 * The visitor analytics page script across the platform: live sites per analytics mode, sites that
 * reached the daily event cap today, and the platform switch. Contributor-only.
 */
export async function GET(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    requireContributor(session);
    const [modes, capped, settings] = await Promise.all([
      prisma.project.groupBy({
        by: ['analytics'],
        where: { deployments: { some: { status: 'DEPLOYED' } } },
        _count: { _all: true },
      }),
      sitesCappedToday(),
      platformSettingsService.get(),
    ]);
    const count = (mode: string) => modes.find((m) => m.analytics === mode)?._count._all ?? 0;
    return NextResponse.json({
      success: true,
      data: {
        scriptEnabled: settings.analyticsScript,
        full: count('full'),
        server: count('server'),
        off: count('off'),
        cappedToday: capped,
        dailyCap: DAILY_EVENT_CAP,
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
