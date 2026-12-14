import { NextRequest, NextResponse } from 'next/server';
import { authService } from '@/services/auth';
import { cohortService } from '@/services/cohort';
import { canUseDatabase, pocketBaseSettings } from '@/services/database';
import { getTokenFromCookie } from '@/lib/auth-cookie';
import { UnauthorizedError } from '@/lib/errors';
import type { ClientSession } from '@/lib/client-session';

/**
 * GET /api/auth/session – returns current user from cookie JWT.
 * Returns 200 with data: null when not logged in or token invalid.
 */
export async function GET(req: NextRequest): Promise<NextResponse<unknown>> {
  const token = getTokenFromCookie(req);
  if (!token) {
    return NextResponse.json({ success: true, data: null }, { status: 200 });
  }
  try {
    const user = await authService.verifySession(token);
    // Shows the Batches menu item; looked up per request so an ended membership hides it at once.
    const inCohort = (await cohortService.myMemberships(user.userId)).length > 0;
    return NextResponse.json({
      success: true,
      data: { userId: user.userId, email: user.email, role: user.role, impersonating: Boolean(user.impersonatorId), inCohort, database: canUseDatabase(pocketBaseSettings(), user.email) } satisfies ClientSession,
    });
  } catch (e) {
    if (e instanceof UnauthorizedError) {
      return NextResponse.json({ success: true, data: null }, { status: 200 });
    }
    throw e;
  }
}
