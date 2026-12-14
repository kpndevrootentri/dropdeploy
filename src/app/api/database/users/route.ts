import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { handleApiError } from '@/lib/api-error';
import { parsePageQuery } from '@/lib/pagination';
import { databaseService } from '@/services/database';

/** GET /api/database/users?page=&pageSize= – one page of the people signed up to the user's app, newest first. */
export async function GET(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const query = parsePageQuery(req.nextUrl.searchParams);
    return NextResponse.json({ success: true, data: await databaseService.listAppUsers(session.userId, query) });
  } catch (error) {
    return handleApiError(error);
  }
}
