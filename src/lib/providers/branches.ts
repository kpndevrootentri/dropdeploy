import { AppError, GitReconnectRequiredError, NotFoundError } from '@/lib/errors';
import type { GitSource } from '@/lib/git-url';

export interface RepoBranches {
  defaultBranch: string;
  branches: string[];
}

// ponytail: 300 branches; the form's "Other…" covers the rest, add search if that is not enough.
export const MAX_BRANCH_PAGES = 3;
export const BRANCH_PAGE_SIZE = 100;
/** One budget for a whole lookup, so the form never waits on several timeouts in a row. */
export const BRANCH_LOOKUP_TIMEOUT_MS = 8000;

const unavailable = (): AppError => new AppError('GIT_PROVIDER_UNAVAILABLE', 'The git provider did not answer. Try again in a moment.', 502);

/** GETs a provider API URL for the branch lookup. `reconnect` names the provider whose token was sent, if one was. */
export async function getBranchJson<T>(url: string, headers: Record<string, string>, signal: AbortSignal, reconnect: GitSource | null): Promise<T> {
  const res = await fetch(url, { headers, signal }).catch(() => { throw unavailable(); });
  if (res.status === 401 && reconnect) throw new GitReconnectRequiredError(reconnect);
  if (res.status === 403 || res.status === 429) {
    throw new AppError('RATE_LIMIT_EXCEEDED', 'The git provider is limiting requests right now. Try again in a few minutes.', 429);
  }
  if (res.status >= 500) throw unavailable();
  if (!res.ok) throw new NotFoundError('Repository');
  return res.json().catch(() => { throw unavailable(); }) as Promise<T>;
}
