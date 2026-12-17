import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { projectService } from '@/services/project';
import { userRepository } from '@/repositories/user.repository';
import { createProjectSchema, oneClickProjectSchema } from '@/validators/project.validator';
import { handleApiError } from '@/lib/api-error';
import { toPublicProject, withPublicDeployments } from '@/lib/public-project';

/**
 * GET /api/projects – list current user's projects plus quota info.
 */
export async function GET(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const [projects, user] = await Promise.all([
      projectService.listByUser(session.userId),
      userRepository.findById(session.userId),
    ]);
    const quota = {
      used: projects.length,
      limit: user?.projectQuota ?? 5,
      available: Math.max(0, (user?.projectQuota ?? 5) - projects.length),
    };
    return NextResponse.json({ success: true, data: projects.map((p) => toPublicProject(withPublicDeployments(p))), quota });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * POST /api/projects – create a new project.
 */
export async function POST(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const body = await req.json();
    const dto = body?.source === 'TEMPLATE' ? oneClickProjectSchema.parse(body) : createProjectSchema.parse(body);
    const project = await projectService.create(session.userId, dto);
    return NextResponse.json({ success: true, data: toPublicProject(project) });
  } catch (error) {
    return handleApiError(error);
  }
}
