import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { requireContributor } from '@/lib/require-contributor';
import { adminService } from '@/services/admin';
import { handleApiError } from '@/lib/api-error';
import { z } from 'zod';
import { invitePath, inviteService } from '@/services/invite';
import { parsePageQuery, toPage, wantsPage } from '@/lib/pagination';

const inviteUserSchema = z.object({
  email: z.string().email(),
});

/**
 * GET /api/admin/users – list all users (contributor only). With ?page=, ?pageSize= or ?q= it
 * answers one Page of them instead; the owner pickers still call it bare for the full list.
 */
export async function GET(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    requireContributor(session);
    const params = req.nextUrl.searchParams;
    if (wantsPage(params)) {
      const query = parsePageQuery(params);
      const { rows, total } = await adminService.listUsersPage(query);
      return NextResponse.json({ success: true, data: toPage(rows, total, query) });
    }
    const users = await adminService.listAllUsers();
    return NextResponse.json({ success: true, data: users });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * POST /api/admin/users – invite a user (contributor only) and email them their
 * one-time invite link. The link path is also returned once, as a fallback; it
 * is not stored and cannot be fetched again.
 */
export async function POST(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    requireContributor(session);
    const body = await req.json();
    const { email } = inviteUserSchema.parse(body);
    const { user, inviteToken } = await adminService.inviteUser(email, session.userId);
    const emailed = await inviteService.sendLink(user.email, inviteToken, 'invite');
    return NextResponse.json(
      { success: true, data: { user, invitePath: invitePath(inviteToken), emailed } },
      { status: 201 },
    );
  } catch (error) {
    return handleApiError(error);
  }
}
