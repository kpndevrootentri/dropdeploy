import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { hubService } from '@/services/hub';
import { updateProfileSchema } from '@/validators/hub.validator';
import { checkRateLimit } from '@/lib/rate-limit';
import { handleApiError } from '@/lib/api-error';

/** GET /api/auth/profile – the signed-in user's public profile settings. Never includes the email. */
export async function GET(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    return NextResponse.json({ success: true, data: await hubService.getProfile(session.userId) });
  } catch (error) {
    return handleApiError(error);
  }
}

/** PUT /api/auth/profile – name, portfolio handle, bio and consents. Omitted fields stay as they are. */
export async function PUT(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const limited = checkRateLimit(`profile-update:${session.userId}`, { windowMs: 15 * 60_000, max: 30 });
    if (limited) return limited;
    const dto = updateProfileSchema.parse(await req.json());
    return NextResponse.json({ success: true, data: await hubService.updateProfile(session.userId, dto) });
  } catch (error) {
    return handleApiError(error);
  }
}
