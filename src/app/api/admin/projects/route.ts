import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { ProjectType } from '@prisma/client';
import { getSession } from '@/lib/get-session';
import { requireContributor } from '@/lib/require-contributor';
import { adminService } from '@/services/admin';
import { handleApiError } from '@/lib/api-error';
import { toPublicProject } from '@/lib/public-project';
import { parsePageQuery, toPage } from '@/lib/pagination';
import { PROJECT_SORTS } from '@/repositories/project.repository';

const listSchema = z.object({
  type: z.nativeEnum(ProjectType).optional(),
  sort: z.enum(PROJECT_SORTS).default('newest'),
});

/**
 * GET /api/admin/projects?page=&pageSize=&q=&status=failed&type=WORDPRESS&sort=name – one page of all projects (contributor only).
 * meta.failedCount counts every project whose latest deployment failed, and meta.typeCounts the projects of each stack,
 * whatever the page, search or filter.
 */
export async function GET(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    requireContributor(session);
    const params = req.nextUrl.searchParams;
    const query = parsePageQuery(params);
    const { type, sort } = listSchema.parse({ type: params.get('type') || undefined, sort: params.get('sort') || undefined });
    const { rows, total, failedCount, typeCounts } = await adminService.listProjectsPage({
      ...query, failedOnly: params.get('status') === 'failed', type, sort,
    });
    return NextResponse.json({ success: true, data: { ...toPage(rows.map(toPublicProject), total, query), meta: { failedCount, typeCounts } } });
  } catch (error) {
    return handleApiError(error);
  }
}
