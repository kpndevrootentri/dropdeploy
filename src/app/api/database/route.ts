import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { handleApiError } from '@/lib/api-error';
import { checkDatabaseMutationRateLimit } from '@/lib/rate-limit';
import { databaseService } from '@/services/database';
import { enableDatabaseSchema } from '@/validators/database.validator';

/** GET /api/database – whether databases are available here, and the user's handle if they turned theirs on. */
export async function GET(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    return NextResponse.json({ success: true, data: await databaseService.getStatus(session.userId) });
  } catch (error) {
    return handleApiError(error);
  }
}

/** POST /api/database – turn on the user's database. Body: { handle }. The handle cannot be changed later. */
export async function POST(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const limited = checkDatabaseMutationRateLimit(session.userId);
    if (limited) return limited;
    const { handle } = enableDatabaseSchema.parse(await req.json());
    return NextResponse.json({ success: true, data: await databaseService.enable(session.userId, handle) });
  } catch (error) {
    return handleApiError(error);
  }
}
