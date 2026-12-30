import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { requireContributor } from '@/lib/require-contributor';
import { courseService } from '@/services/course';
import { createCourseSchema } from '@/validators/course.validator';
import { handleApiError } from '@/lib/api-error';

/** GET /api/admin/courses – every course with its batch count (contributor only). */
export async function GET(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    requireContributor(session);
    return NextResponse.json({ success: true, data: await courseService.list() });
  } catch (error) {
    return handleApiError(error);
  }
}

/** POST /api/admin/courses – create a public course page (contributor only). */
export async function POST(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    requireContributor(session);
    const dto = createCourseSchema.parse(await req.json());
    return NextResponse.json({ success: true, data: await courseService.create(dto, session.userId) }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
