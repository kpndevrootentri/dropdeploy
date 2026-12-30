import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { hubService } from '@/services/hub';
import { handleSchema } from '@/validators/hub.validator';
import { checkRateLimit } from '@/lib/rate-limit';
import { handleApiError } from '@/lib/api-error';

/** GET /api/auth/profile/handle?handle=… – whether a portfolio address is free, for the settings form. */
export async function GET(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const limited = checkRateLimit(`profile-handle:${session.userId}`, { windowMs: 60_000, max: 60 });
    if (limited) return limited;
    const handle = handleSchema.parse(req.nextUrl.searchParams.get('handle') ?? '');
    return NextResponse.json({ success: true, data: { available: await hubService.isHandleAvailable(handle, session.userId) } });
  } catch (error) {
    return handleApiError(error);
  }
}
