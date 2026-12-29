/**
 * GitLab API client — all GitLab-specific URLs, types, and fetch logic live here.
 */

import { GitReconnectRequiredError } from '@/lib/errors';
import { BRANCH_LOOKUP_TIMEOUT_MS, BRANCH_PAGE_SIZE, MAX_BRANCH_PAGES, getBranchJson, type RepoBranches } from './branches';

export const GITLAB_BASE_URL        = 'https://gitlab.com';
export const GITLAB_API_BASE_URL    = `${GITLAB_BASE_URL}/api/v4`;
export const GITLAB_AUTHORIZE_URL   = `${GITLAB_BASE_URL}/oauth/authorize`;
export const GITLAB_TOKEN_URL       = `${GITLAB_BASE_URL}/oauth/token`;
export const GITLAB_USER_URL        = `${GITLAB_API_BASE_URL}/user`;
export const GITLAB_PROJECTS_URL    = `${GITLAB_API_BASE_URL}/projects`;

/** Path appended to APP_URL to form the OAuth redirect URI. */
export const GITLAB_CALLBACK_PATH = '/api/auth/gitlab/callback';
export const gitlabCallbackUrl = (appUrl: string): string => `${appUrl}${GITLAB_CALLBACK_PATH}`;

// ---------------------------------------------------------------------------
// Response shapes
// ---------------------------------------------------------------------------

export interface GitLabTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

export interface GitLabUser {
  id: number;
  username: string;
  avatar_url: string;
}

interface GLRepo {
  id: number;
  name: string;
  path_with_namespace: string;
  http_url_to_repo: string;
  visibility: string;
  default_branch: string | null;
  description: string | null;
  last_activity_at: string;
}

export interface RepoItem {
  id: string;
  name: string;
  fullName: string;
  url: string;
  private: boolean;
  defaultBranch: string;
  description: string | null;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// API functions
// ---------------------------------------------------------------------------

/** Exchange an OAuth authorization code for tokens. GitLab returns refresh token + expiry. */
export async function exchangeGitLabCode(
  clientId: string,
  clientSecret: string,
  code: string,
  redirectUri: string,
): Promise<GitLabTokenResponse> {
  const res = await fetch(GITLAB_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'authorization_code',
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: redirectUri,
    }),
  });
  if (!res.ok) return {};
  return res.json() as Promise<GitLabTokenResponse>;
}

/**
 * Use a refresh token to obtain a new access token. Returns an empty object when
 * GitLab rejects the refresh token (400 invalid_grant); throws on any other failure.
 */
export async function refreshGitLabToken(
  clientId: string,
  clientSecret: string,
  refreshToken: string,
  redirectUri: string,
): Promise<GitLabTokenResponse> {
  const res = await fetch(GITLAB_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
    }),
  });
  if (res.status === 400) return {};
  if (!res.ok) throw new Error(`GitLab token refresh failed with status ${res.status}`);
  return res.json() as Promise<GitLabTokenResponse>;
}

/** Fetch the authenticated user's GitLab profile. */
export async function fetchGitLabUser(accessToken: string): Promise<{ ok: boolean; user?: GitLabUser; status: number }> {
  const res = await fetch(GITLAB_USER_URL, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) return { ok: false, status: res.status };
  const user = await res.json() as GitLabUser;
  return { ok: true, status: res.status, user };
}

/** List projects the authenticated user is a member of, with optional keyword search. */
export async function fetchGitLabRepos(
  accessToken: string,
  { query, page, perPage }: { query: string; page: number; perPage: number },
): Promise<RepoItem[]> {
  const params = new URLSearchParams({
    membership: 'true',
    order_by: 'last_activity_at',
    per_page: String(perPage),
    page: String(page),
  });
  if (query) params.set('search', query);

  const res = await fetch(`${GITLAB_PROJECTS_URL}?${params}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  // GitLab answers an expired or revoked token with 401 invalid_token.
  if (res.status === 401) throw new GitReconnectRequiredError('GITLAB');
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GitLab API error ${res.status}: ${text}`);
  }

  const data = await res.json() as GLRepo[];
  return data.map((r) => ({
    id: String(r.id),
    name: r.name,
    fullName: r.path_with_namespace,
    url: r.http_url_to_repo,
    private: r.visibility !== 'public',
    defaultBranch: r.default_branch ?? 'main',
    description: r.description ?? null,
    updatedAt: r.last_activity_at,
  }));
}

/** A project's branches (default first) and default branch. Without a token only public projects answer. `path` is "group/subgroup/project". */
export async function fetchGitLabBranches(accessToken: string | undefined, path: string): Promise<RepoBranches> {
  const headers: Record<string, string> = accessToken ? { Authorization: `Bearer ${accessToken}` } : {};
  const signal = AbortSignal.timeout(BRANCH_LOOKUP_TIMEOUT_MS);
  const get = <T>(suffix: string): Promise<T> => getBranchJson<T>(`${GITLAB_PROJECTS_URL}/${encodeURIComponent(path)}${suffix}`, headers, signal, accessToken ? 'GITLAB' : null);

  const { default_branch: defaultBranch } = await get<{ default_branch: string | null }>('');
  // An empty project has no default branch, and no branches.
  if (!defaultBranch) return { defaultBranch: 'main', branches: [] };
  const names: string[] = [];
  for (let page = 1; page <= MAX_BRANCH_PAGES; page++) {
    const batch = await get<{ name: string }[]>(`/repository/branches?per_page=${BRANCH_PAGE_SIZE}&page=${page}`);
    names.push(...batch.map((b) => b.name));
    if (batch.length < BRANCH_PAGE_SIZE) break;
  }
  return { defaultBranch, branches: [defaultBranch, ...names.filter((n) => n !== defaultBranch)] };
}
