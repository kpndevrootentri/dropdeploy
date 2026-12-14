import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { handleApiError } from '@/lib/api-error';
import { databaseService } from '@/services/database';

/** DELETE /api/database/collections/[name]/records/[id] – delete one record. */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ name: string; id: string }> },
): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const { name, id } = await params;
    await databaseService.deleteRecord(session.userId, name, id);
    return NextResponse.json({ success: true });
  } catch (error) {
    return handleApiError(error);
  }
}
