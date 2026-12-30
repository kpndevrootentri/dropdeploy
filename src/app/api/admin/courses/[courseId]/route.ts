import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { requireContributor } from '@/lib/require-contributor';
import { courseService } from '@/services/course';
import { updateCourseSchema } from '@/validators/course.validator';
import { handleApiError } from '@/lib/api-error';

/** PATCH /api/admin/courses/[courseId] – edit a course's name, URL name, description or enquiry link (contributor only). */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ courseId: string }> },
): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    requireContributor(session);
    const { courseId } = await params;
    const dto = updateCourseSchema.parse(await req.json());
    return NextResponse.json({ success: true, data: await courseService.update(courseId, dto, session.userId) });
  } catch (error) {
    return handleApiError(error);
  }
}
