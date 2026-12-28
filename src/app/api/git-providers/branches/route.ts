import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { handleApiError } from '@/lib/api-error';
import { gitlabPathFromUrl, parseSafeRepoUrl, repoFullNameFromUrl } from '@/lib/git-url';
import { fetchGitHubBranches } from '@/lib/providers/github';
import { fetchGitLabBranches } from '@/lib/providers/gitlab';
import { checkBranchLookupRateLimit } from '@/lib/rate-limit';
import { gitProviderService } from '@/services/git-provider';
import { z } from 'zod';

const schema = z.object({ repoUrl: z.string().max(500) });

/** POST /api/git-providers/branches: the branches of a github.com or gitlab.com repo URL. */
export async function POST(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const limited = checkBranchLookupRateLimit(session.userId);
    if (limited) return limited;
    const { repoUrl } = schema.parse(await req.json());

    // Rejects any other host, so a token is only ever sent to its own provider.
    const { host } = parseSafeRepoUrl(repoUrl);
    const data = host === 'gitlab.com'
      ? await gitProviderService.readRepo(session.userId, 'GITLAB', (token) => fetchGitLabBranches(token, gitlabPathFromUrl(repoUrl)))
      : await gitProviderService.readRepo(session.userId, 'GITHUB', (token) => fetchGitHubBranches(token, repoFullNameFromUrl(repoUrl)));
    return NextResponse.json({ success: true, data });
  } catch (error) {
    return handleApiError(error);
  }
}
