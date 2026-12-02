import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { requireContributor } from '@/lib/require-contributor';
import { adminService } from '@/services/admin';
import { handleApiError } from '@/lib/api-error';
import { toPublicProject } from '@/lib/public-project';
import { parsePageQuery, toPage } from '@/lib/pagination';

/**
 * GET /api/admin/projects?page=&pageSize=&q=&status=failed – one page of all projects (contributor only).
 * meta.failedCount counts every project whose latest deployment failed, whatever the page or search.
 */
export async function GET(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    requireContributor(session);
    const params = req.nextUrl.searchParams;
    const query = parsePageQuery(params);
    const { rows, total, failedCount } = await adminService.listProjectsPage({ ...query, failedOnly: params.get('status') === 'failed' });
    return NextResponse.json({ success: true, data: { ...toPage(rows.map(toPublicProject), total, query), meta: { failedCount } } });
  } catch (error) {
    return handleApiError(error);
  }
}
