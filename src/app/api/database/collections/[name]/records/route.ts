import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { handleApiError } from '@/lib/api-error';
import { parsePageQuery } from '@/lib/pagination';
import { databaseService } from '@/services/database';

/** GET /api/database/collections/[name]/records?page=&pageSize= – one page of a collection's records, newest first. */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ name: string }> },
): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const { name } = await params;
    const query = parsePageQuery(req.nextUrl.searchParams);
    return NextResponse.json({ success: true, data: await databaseService.listRecords(session.userId, name, query) });
  } catch (error) {
    return handleApiError(error);
  }
}
