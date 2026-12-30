import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { hubService } from '@/services/hub';
import { reviewDecisionSchema } from '@/validators/hub.validator';
import { withPublicDeployments } from '@/lib/public-project';
import { checkRateLimit } from '@/lib/rate-limit';
import { handleApiError } from '@/lib/api-error';

type RouteCtx = { params: Promise<{ cohortId: string; projectId: string }> };

/**
 * GET /api/cohorts/[cohortId]/projects/[projectId]/review – the project, its showcase entry and
 * the batch's review queue. Mentors of the batch and admins; everyone else gets a 404.
 */
export async function GET(req: NextRequest, { params }: RouteCtx): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const limited = checkRateLimit(`hub-review-read:${session.userId}`, { windowMs: 60_000, max: 120 });
    if (limited) return limited;
    const { cohortId, projectId } = await params;
    const view = await hubService.reviewView(cohortId, projectId, session);
    return NextResponse.json({ success: true, data: { ...view, project: withPublicDeployments(view.project) } });
  } catch (error) {
    return handleApiError(error);
  }
}

/** POST – verify or request changes. Active mentors of the batch only, never the owner; others get a 404. */
export async function POST(req: NextRequest, { params }: RouteCtx): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const limited = checkRateLimit(`hub-review:${session.userId}`, { windowMs: 60 * 60_000, max: 120 });
    if (limited) return limited;
    const { cohortId, projectId } = await params;
    const dto = reviewDecisionSchema.parse(await req.json());
    return NextResponse.json({ success: true, data: await hubService.decide(cohortId, projectId, session.userId, dto) });
  } catch (error) {
    return handleApiError(error);
  }
}
