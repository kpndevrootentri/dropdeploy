import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { hubService } from '@/services/hub';
import { checkRateLimit } from '@/lib/rate-limit';
import { handleApiError } from '@/lib/api-error';

type RouteCtx = { params: Promise<{ id: string }> };

const LIMIT = { windowMs: 60 * 60_000, max: 30 };

/** GET /api/projects/[id]/showcase/submit – whether the owner can submit right now, and why not. */
export async function GET(req: NextRequest, { params }: RouteCtx): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const { id } = await params;
    return NextResponse.json({ success: true, data: await hubService.status(id, session.userId) });
  } catch (error) {
    return handleApiError(error);
  }
}

/** POST /api/projects/[id]/showcase/submit – the owner sends the project to their batch mentors (or resubmits). */
export async function POST(req: NextRequest, { params }: RouteCtx): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const limited = checkRateLimit(`hub-submit:${session.userId}`, LIMIT);
    if (limited) return limited;
    const { id } = await params;
    return NextResponse.json({ success: true, data: await hubService.submit(id, session.userId) });
  } catch (error) {
    return handleApiError(error);
  }
}

/** DELETE /api/projects/[id]/showcase/submit – the owner takes a submission back before a mentor decides. */
export async function DELETE(req: NextRequest, { params }: RouteCtx): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const limited = checkRateLimit(`hub-submit:${session.userId}`, LIMIT);
    if (limited) return limited;
    const { id } = await params;
    return NextResponse.json({ success: true, data: await hubService.withdraw(id, session.userId) });
  } catch (error) {
    return handleApiError(error);
  }
}
