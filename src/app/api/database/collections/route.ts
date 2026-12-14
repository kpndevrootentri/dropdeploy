import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { handleApiError } from '@/lib/api-error';
import { checkDatabaseMutationRateLimit } from '@/lib/rate-limit';
import { databaseService } from '@/services/database';
import { createCollectionSchema } from '@/validators/database.validator';

/** GET /api/database/collections – the user's collections, by short name. */
export async function GET(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    return NextResponse.json({ success: true, data: await databaseService.listCollections(session.userId) });
  } catch (error) {
    return handleApiError(error);
  }
}

/** POST /api/database/collections – create a collection. Body: { name, preset, fields }. */
export async function POST(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const limited = checkDatabaseMutationRateLimit(session.userId);
    if (limited) return limited;
    const dto = createCollectionSchema.parse(await req.json());
    return NextResponse.json({ success: true, data: await databaseService.createCollection(session.userId, dto) }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
