import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { requireContributor } from '@/lib/require-contributor';
import { hubService } from '@/services/hub';
import { checkRateLimit } from '@/lib/rate-limit';
import { handleApiError } from '@/lib/api-error';

/**
 * DELETE /api/admin/showcase/[projectId]/badge – removes the "Verified" badge (contributor only).
 * The entry goes back to draft and stays off the hub until a mentor verifies it again.
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ projectId: string }> },
): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    requireContributor(session);
    const limited = checkRateLimit(`hub-badge-remove:${session.userId}`, { windowMs: 60 * 60_000, max: 60 });
    if (limited) return limited;
    const { projectId } = await params;
    return NextResponse.json({ success: true, data: await hubService.removeBadge(projectId, session.userId) });
  } catch (error) {
    return handleApiError(error);
  }
}
