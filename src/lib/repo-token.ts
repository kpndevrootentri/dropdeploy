import { gitProviderService } from '@/services/git-provider';
import { GitReconnectRequiredError } from '@/lib/errors';
import type { GitSource } from '@/lib/git-url';

/** The user's stored token for reading a repo, or undefined to try public access. */
export async function readTokenFor(userId: string, source: GitSource): Promise<string | undefined> {
  try {
    return (await gitProviderService.getTokenOrReconnect(userId, source)) ?? undefined;
  } catch (err) {
    if (err instanceof GitReconnectRequiredError) throw err;
    return undefined; // Token unreadable or GitLab unreachable
  }
}
