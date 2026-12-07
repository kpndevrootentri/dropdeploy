'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Loader2, Search, Lock, Globe, RefreshCw, GitBranch, ArrowLeft, Link2 } from 'lucide-react';
import { useGitConnect, type GitConnect } from '@/hooks/use-git-connect';
import { GitReconnectRequiredError } from '@/lib/errors';
import { fetchOrLogin } from '@/lib/fetch-or-login';
import { GIT_SOURCE_LABELS, type GitSource } from '@/lib/git-url';
import { formatRelative, NETWORK_ERROR } from '@/lib/utils';

interface RepoItem {
  id: string;
  name: string;
  fullName: string;
  url: string;
  private: boolean;
  defaultBranch: string;
  description: string | null;
  updatedAt: string;
}

export interface RepoPickerProps {
  provider: GitSource;
  onSelect: (repo: RepoItem) => void;
  onBack: () => void;
}

/** Opens `provider`'s sign-in popup through `gitConnect`, for an error with code GIT_RECONNECT_REQUIRED. */
export function ReconnectButton({ provider, gitConnect: { connecting, connect } }: { provider: GitSource; gitConnect: GitConnect }): React.ReactElement {
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => connect(provider)} disabled={connecting !== null}>
      {connecting ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Link2 className="mr-1.5 h-4 w-4" />}
      {connecting ? 'Connecting…' : `Reconnect ${GIT_SOURCE_LABELS[provider]}`}
    </Button>
  );
}

export function RepoPicker({ provider, onSelect, onBack }: RepoPickerProps): React.ReactElement {
  const [query, setQuery] = useState('');
  const [repos, setRepos] = useState<RepoItem[]>([]);
  // The search and page the list shows; Load more asks for the next page of that search.
  const [paging, setPaging] = useState({ q: '', page: 1, hasMore: false });
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<{ message: string; needsReconnect: boolean } | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // Only the latest request may update the list: a new search drops an older search or Load more.
  const requestRef = useRef(0);
  const listRef = useRef<HTMLUListElement>(null);
  // Index of the first repo the pending Load more adds, so focus can land there.
  const firstNewRef = useRef<number | null>(null);

  const fetchRepos = useCallback(async (q: string, { refresh = false, page = 1 } = {}): Promise<void> => {
    const requestId = ++requestRef.current;
    const isLoadMore = page > 1;
    if (isLoadMore) setLoadingMore(true);
    else setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ q, page: String(page) });
      if (refresh) params.set('refresh', '1');
      const res = await fetchOrLogin(`/api/git-providers/${provider.toLowerCase()}/repos?${params}`);
      const data = await res.json().catch(() => ({}));
      if (requestId !== requestRef.current) return;
      if (!res.ok) {
        if (!isLoadMore) setRepos([]);
        setError({
          message: data?.error?.message ?? 'Failed to load repositories',
          needsReconnect: data?.error?.code === GitReconnectRequiredError.CODE,
        });
      } else {
        const next: RepoItem[] = data.data ?? [];
        setRepos((prev) => {
          if (!isLoadMore) return next;
          const seen = new Set(prev.map((r) => r.id));
          return [...prev, ...next.filter((r) => !seen.has(r.id))];
        });
        setPaging({ q, page, hasMore: data.hasMore === true });
      }
    } catch {
      if (requestId !== requestRef.current) return;
      if (!isLoadMore) setRepos([]);
      setError({ message: NETWORK_ERROR, needsReconnect: false });
    } finally {
      if (requestId === requestRef.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [provider]);

  // Fresh page 1: the cached one may belong to the token that was just replaced.
  const reloadAfterConnect = useCallback((): void => void fetchRepos(query, { refresh: true }), [fetchRepos, query]);
  // Also on close: a sign-in that finished without its message still replaced the token.
  const gitConnect = useGitConnect(reloadAfterConnect, reloadAfterConnect);

  useEffect(() => {
    void fetchRepos('');
    setTimeout(() => searchRef.current?.focus(), 50);
  }, [fetchRepos]);

  // Load more disables its button while loading and removes it after the last page; both drop focus to the page.
  useEffect(() => {
    const index = firstNewRef.current;
    firstNewRef.current = null;
    if (index === null || paging.page === 1 || document.activeElement !== document.body) return;
    const buttons = listRef.current?.querySelectorAll('button');
    buttons?.[Math.min(index, buttons.length - 1)]?.focus();
  }, [paging]);

  const handleQueryChange = (value: string): void => {
    setQuery(value);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => void fetchRepos(value), 300);
  };

  const label = GIT_SOURCE_LABELS[provider];

  const errorBlock = error && (
    <div role="alert" className="flex flex-col items-center gap-3 px-4 py-8 text-center text-sm text-destructive">
      <p>{error.message}</p>
      {error.needsReconnect && <ReconnectButton provider={provider} gitConnect={gitConnect} />}
      {gitConnect.error && <p>{gitConnect.error}</p>}
    </div>
  );

  return (
    <div className="flex flex-col gap-4">
      {/* Back + title */}
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          Back
        </button>
        <span className="text-sm font-semibold">Pick a {label} repository</span>
      </div>

      {/* Search */}
      <div className="flex items-center gap-2 rounded-lg border bg-muted/30 px-3 py-1.5 focus-within:ring-2 focus-within:ring-ring">
        <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
        <Input
          ref={searchRef}
          value={query}
          onChange={(e) => handleQueryChange(e.target.value)}
          placeholder={`Search ${label} repositories…`}
          aria-label={`Search ${label} repositories`}
          className="h-7 border-0 bg-transparent px-0 focus-visible:ring-0 focus-visible:ring-offset-0"
        />
        <button
          type="button"
          onClick={() => void fetchRepos(query, { refresh: true })}
          title="Refresh"
          aria-label="Refresh"
          className="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* List */}
      <div className="rounded-lg border overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading repositories…
          </div>
        ) : repos.length === 0 ? (
          errorBlock || (
            <div className="px-4 py-8 text-center text-sm text-muted-foreground">
              {query ? `No repositories matching "${query}"` : 'No repositories found'}
            </div>
          )
        ) : (
          <ul ref={listRef}>
            {repos.map((repo) => (
              <li key={repo.id} className="border-b last:border-0">
                <button
                  type="button"
                  onClick={() => onSelect(repo)}
                  className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50"
                >
                  <span className="mt-0.5 shrink-0 text-muted-foreground">
                    {repo.private
                      ? <Lock className="h-3.5 w-3.5" />
                      : <Globe className="h-3.5 w-3.5" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium">{repo.fullName}</span>
                      {repo.private && (
                        <Badge variant="outline" className="h-4 shrink-0 px-1.5 text-[10px]">
                          Private
                        </Badge>
                      )}
                    </div>
                    {repo.description && (
                      <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                        {repo.description}
                      </p>
                    )}
                    <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground">
                      <span className="flex items-center gap-0.5">
                        <GitBranch className="h-3 w-3" />
                        {repo.defaultBranch}
                      </span>
                      <span>·</span>
                      <span>Updated {formatRelative(repo.updatedAt)}</span>
                    </div>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* A failed Load more keeps the list; the button stays to try again. */}
      {!loading && repos.length > 0 && errorBlock}
      {!loading && repos.length > 0 && paging.hasMore && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            firstNewRef.current = repos.length;
            void fetchRepos(paging.q, { page: paging.page + 1 });
          }}
          disabled={loadingMore}
        >
          {loadingMore && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
          {loadingMore ? 'Loading…' : 'Load more'}
        </Button>
      )}
    </div>
  );
}
