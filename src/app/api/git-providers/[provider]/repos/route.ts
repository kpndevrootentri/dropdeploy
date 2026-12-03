import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { gitProviderService, REPO_PAGE_SIZE, type RepoItem } from '@/services/git-provider';
import { getRedisConnection } from '@/lib/redis';
import { handleApiError } from '@/lib/api-error';
import { GitReconnectRequiredError, ValidationError } from '@/lib/errors';
import type { GitSource } from '@/lib/git-url';

type RouteCtx = { params: Promise<{ provider: string }> };

const CACHE_TTL_SECONDS = 300; // 5 minutes

function parseProvider(raw: string): GitSource {
  const upper = raw.toUpperCase();
  if (upper === 'GITHUB' || upper === 'GITLAB') return upper;
  throw new ValidationError(`Unknown provider: ${raw}`);
}

/**
 * GET /api/git-providers/:provider/repos?q=&page=&refresh=1
 * Lists/searches repos from the connected provider. Page 1 is Redis-cached for 5 minutes; Load more pages
 * are always fetched fresh, so after a refresh they line up with page 1 on a sort that keeps changing.
 * `hasMore` is true when the page came back full, so the next page may have repos.
 */
export async function GET(
  req: NextRequest,
  { params }: RouteCtx,
): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    const { provider: rawProvider } = await params;
    const provider = parseProvider(rawProvider);

    const { searchParams } = new URL(req.url);
    const query = searchParams.get('q') ?? '';
    const page = Math.max(1, parseInt(searchParams.get('page') ?? '1', 10));
    const forceRefresh = searchParams.get('refresh') === '1';

    const cacheKey = `repos:${session.userId}:${provider}:${page}:${query}`;
    const redis = getRedisConnection();

    const isCacheable = page === 1;
    if (isCacheable && !forceRefresh) {
      const cached = await redis.get(cacheKey);
      if (cached) {
        const repos = JSON.parse(cached) as RepoItem[];
        return NextResponse.json({ success: true, data: repos, hasMore: repos.length >= REPO_PAGE_SIZE, cached: true });
      }
    }

    const repos = await gitProviderService.listRepos(session.userId, provider, query, page).catch(async (err: unknown) => {
      // The picker opens on the unfiltered page 1; drop its cache so the next open shows Reconnect too.
      if (err instanceof GitReconnectRequiredError) await redis.del(`repos:${session.userId}:${provider}:1:`);
      throw err;
    });
    if (isCacheable) await redis.set(cacheKey, JSON.stringify(repos), 'EX', CACHE_TTL_SECONDS);

    return NextResponse.json({ success: true, data: repos, hasMore: repos.length >= REPO_PAGE_SIZE });
  } catch (error) {
    return handleApiError(error);
  }
}
