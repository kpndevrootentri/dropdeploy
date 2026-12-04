import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { detectFromRawUrl } from '@/lib/type-detector';
import { gitProviderService } from '@/services/git-provider';
import { handleApiError } from '@/lib/api-error';
import { sourceOfRepoUrl } from '@/lib/git-url';
import { GitReconnectRequiredError } from '@/lib/errors';
import { z } from 'zod';

const schema = z.object({
  repoUrl: z.string().url(),
  branch: z.string().min(1).default('main'),
});

/**
 * POST /api/detect-type
 * Detects the project type from a repo URL by fetching indicator files via
 * raw HTTP (no clone). Uses the user's stored OAuth token for private repos.
 */
export async function POST(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const body = await req.json();
    const { repoUrl, branch } = schema.parse(body);

    // By host, so a token is only ever sent to its own provider.
    const source = sourceOfRepoUrl(repoUrl);
    let token: string | undefined;
    try {
      token = (await gitProviderService.getTokenOrReconnect(session.userId, source)) ?? undefined;
    } catch (err) {
      if (err instanceof GitReconnectRequiredError) throw err;
      // Token unreadable or GitLab unreachable — try public access
    }

    // A token the provider refuses throws GitReconnectRequiredError, answered as 409 for the form's Reconnect.
    const result = await detectFromRawUrl(repoUrl, branch, token);
    return NextResponse.json({ success: true, data: result });
  } catch (error) {
    return handleApiError(error);
  }
}
