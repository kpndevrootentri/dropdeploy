import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { handleApiError } from '@/lib/api-error';
import { projectService } from '@/services/project';
import { analyticsGoalsSchema } from '@/validators/project.validator';

/**
 * PUT /api/projects/:id/analytics/goals  { goals: string[] }
 * Replaces the site's goals: paths ("/thanks") or custom event names. Owner only.
 */
export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const { id } = await params;
    const { goals } = analyticsGoalsSchema.parse(await req.json());
    const project = await projectService.update(id, session.userId, { analyticsGoals: goals });
    return NextResponse.json({ success: true, data: { goals: project.analyticsGoals } });
  } catch (error) {
    return handleApiError(error);
  }
}
