import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { handleApiError } from '@/lib/api-error';
import { databaseService } from '@/services/database';

/** DELETE /api/database/collections/[name] – delete one of the user's collections and its records. */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ name: string }> },
): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const { name } = await params;
    await databaseService.deleteCollection(session.userId, name);
    return NextResponse.json({ success: true });
  } catch (error) {
    return handleApiError(error);
  }
}
