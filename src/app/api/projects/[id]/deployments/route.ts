import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { projectService } from '@/services/project';
import { deploymentService } from '@/services/deployment';
import { deploymentRepository } from '@/repositories/deployment.repository';
import { handleApiError } from '@/lib/api-error';
import { toPublicDeployment } from '@/lib/public-project';

const PAGE_LIMIT = 5;

/**
 * GET /api/projects/:id/deployments?skip=N&limit=N
 * Returns a paginated list of deployments for a project (excludes buildLog for size).
 * `previousDeployedCommit` is the commit of the newest successful deployment older
 * than this page, so the dashboard can link the page's last rows to their changes.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const { id } = await params;

    // Ownership check (throws NotFoundError if missing or wrong user)
    await projectService.getById(id, session.userId);

    const url = new URL(req.url);
    const skip = Math.max(0, parseInt(url.searchParams.get('skip') ?? '0', 10));
    const limit = Math.min(
      PAGE_LIMIT,
      Math.max(1, parseInt(url.searchParams.get('limit') ?? String(PAGE_LIMIT), 10))
    );

    const [deployments, total] = await Promise.all([
      deploymentRepository.findByProjectId(id, limit, skip),
      deploymentRepository.countByProjectId(id),
    ]);
    const previousDeployedCommit = await deploymentService.previousDeployedCommit(id, deployments);

    return NextResponse.json({ success: true, data: { deployments: deployments.map(toPublicDeployment), total, previousDeployedCommit } });
  } catch (error) {
    return handleApiError(error);
  }
}
