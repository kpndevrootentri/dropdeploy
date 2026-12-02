import { NextRequest, NextResponse } from 'next/server';
import type { ZodType } from 'zod';
import { getSession } from '@/lib/get-session';
import { requireContributor } from '@/lib/require-contributor';
import { handleApiError } from '@/lib/api-error';
import { ValidationError } from '@/lib/errors';
import { packageRuleService } from '@/services/package-rule/package-rule.service';
import { addPackageRuleSchema, packageNameSchema } from '@/validators/package-rule.validator';

/** The schema's own message, such as the package-name hint, instead of "Validation failed". */
function parse<T>(schema: ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? 'Invalid input');
  return parsed.data;
}

/**
 * GET /api/admin/packages – the built-in blocklist, admin entries and the server's env lists (contributor only).
 */
export async function GET(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    requireContributor(await getSession(req));
    return NextResponse.json({ success: true, data: await packageRuleService.list() });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * POST /api/admin/packages – block a name or allow a built-in one (contributor only).
 */
export async function POST(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    requireContributor(session);
    const dto = parse(addPackageRuleSchema, await req.json().catch(() => null));
    return NextResponse.json({ success: true, data: await packageRuleService.add(session.userId, dto) }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * DELETE /api/admin/packages?name= – remove an admin entry (contributor only).
 * A query param, because scoped names contain a slash.
 */
export async function DELETE(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    requireContributor(session);
    await packageRuleService.remove(session.userId, parse(packageNameSchema, req.nextUrl.searchParams.get('name') ?? ''));
    return NextResponse.json({ success: true });
  } catch (error) {
    return handleApiError(error);
  }
}
