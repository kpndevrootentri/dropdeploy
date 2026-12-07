'use client';

/**
 * Page-number list whose page and search live in the URL (?page=&q=), so reload, back and shared links keep them.
 * Other query params already in the URL are kept. The endpoint answers { success, data: Page<T, M> }.
 *
 * The calling page must sit inside a <Suspense> boundary: Next requires one around useSearchParams.
 *
 * @example
 * // route.ts: a full-list endpoint can add paging only when asked, via wantsPage(params).
 * const query = parsePageQuery(req.nextUrl.searchParams);
 * const [items, total] = await userService.list(query); // repository uses query.skip, query.take, query.q
 * return NextResponse.json({ success: true, data: toPage(items, total, query) });
 * // List extras ride in meta: data: { ...toPage(items, total, query), meta: { failedCount } }
 *
 * // page.tsx (rendered inside <Suspense>)
 * const list = usePaginatedList<User>('/api/admin/users', { params: { role } });
 * <Input value={list.query} onChange={(event) => list.setQuery(event.target.value)} placeholder="Search" />
 * {list.items.map((u) => <UserRow key={u.id} user={u} />)}
 * <Pagination {...list} onPageChange={list.setPage} />
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { fetchOrLogin } from '@/lib/fetch-or-login';
import { DEFAULT_PAGE_SIZE, type Page } from '@/lib/pagination';

export interface PaginatedListOptions {
  pageSize?: number;
  /** Extra filters sent to the endpoint; a change goes back to page 1. */
  params?: Record<string, string | undefined>;
  debounceMs?: number;
}

export interface PaginatedList<T, M = undefined> {
  items: T[];
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
  meta: M | undefined;
  /** The search box text; the fetch follows it after the debounce. */
  query: string;
  setQuery: (q: string) => void;
  setPage: (page: number) => void;
  loading: boolean;
  error: string | null;
  /** Re-fetch the current page; silent keeps loading false (for polling). */
  reload: (opts?: { silent?: boolean }) => Promise<void>;
  /**
   * Changes exactly when the fetched view changes (page, the debounced search, opts.params), not on a reload or
   * a keystroke. Use it to reset per-view UI state such as row selection.
   */
  viewKey: string;
}

type Body<T, M> = { success?: boolean; data?: Page<T, M>; error?: string | { message?: string } } | null;

const LOAD_FAILED = 'Failed to load the list';
const DEFAULT_DEBOUNCE_MS = 300;

export function usePaginatedList<T, M = undefined>(
  endpoint: string,
  opts: PaginatedListOptions = {},
): PaginatedList<T, M> {
  const { pageSize = DEFAULT_PAGE_SIZE, params, debounceMs = DEFAULT_DEBOUNCE_MS } = opts;
  const { replace } = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const urlParams = new URLSearchParams(search);
  const page = Math.max(1, parseInt(urlParams.get('page') ?? '', 10) || 1);
  const q = urlParams.get('q') ?? '';

  const navigate = useCallback(
    (next: { page?: number; q?: string }) => {
      const nextParams = new URLSearchParams(search);
      if (next.q !== undefined) {
        if (next.q) nextParams.set('q', next.q);
        else nextParams.delete('q');
        nextParams.delete('page');
      }
      if (next.page !== undefined) {
        if (next.page > 1) nextParams.set('page', String(next.page));
        else nextParams.delete('page');
      }
      const qs = nextParams.toString();
      replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [search, pathname, replace],
  );

  const [query, setQuery] = useState(q);
  const [seenQ, setSeenQ] = useState(q);
  const [writtenQ, setWrittenQ] = useState<string | null>(null);
  // ?q= changed by a link, not by our own debounced write: show it in the box. Our own write can land
  // after more typing, so it must never overwrite the box.
  if (q !== seenQ) {
    setSeenQ(q);
    if (q !== writtenQ) {
      setQuery(q);
      setWrittenQ(null);
    }
  }

  useEffect(() => {
    const next = query.trim();
    if (next === q) return;
    const timer = setTimeout(() => {
      setWrittenQ(next);
      navigate({ q: next });
    }, debounceMs);
    return () => clearTimeout(timer);
  }, [query, q, debounceMs, navigate]);

  const extra = Object.entries(params ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined);
  const paramsKey = new URLSearchParams(extra).toString();
  const lastParamsKey = useRef(paramsKey);
  useEffect(() => {
    if (lastParamsKey.current === paramsKey) return;
    lastParamsKey.current = paramsKey;
    if (page > 1) navigate({ page: 1 });
  }, [paramsKey, page, navigate]);

  // The endpoint may carry its own query (?cohortId=1): merge into it instead of adding a second '?'.
  const endpointPath = endpoint.split('?')[0];
  const requestParams = new URLSearchParams(endpoint.slice(endpointPath.length));
  requestParams.set('page', String(page));
  requestParams.set('pageSize', String(pageSize));
  requestParams.set('q', q);
  extra.forEach(([key, value]) => requestParams.set(key, value));
  const url = `${endpointPath}?${requestParams}`;
  // The last good page and the URL it answered.
  const [loaded, setLoaded] = useState<{ url: string; data: Page<T, M> } | null>(null);
  const data = loaded?.data ?? null;
  const [error, setError] = useState<string | null>(null);
  // The URL whose request last finished: until it matches, the page shown is loading.
  const [doneUrl, setDoneUrl] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const inFlight = useRef<AbortController | null>(null);
  // The newest load: one it cancels resolves with it, so `await reload()` ends only once fresh rows are on screen.
  const latest = useRef<Promise<void>>(Promise.resolve());

  const load = useCallback((): Promise<void> => {
    inFlight.current?.abort();
    const ctrl = new AbortController();
    inFlight.current = ctrl;
    const fail = (message: string): void => {
      setError(message);
      // Keep the last good page only for this same view (a failed poll); another view's rows must not show under new controls.
      setLoaded((prev) => (prev?.url === url ? prev : null));
    };
    const done: Promise<void> = fetchOrLogin(url, { signal: ctrl.signal })
      .then(async (res) => {
        const body: Body<T, M> = await res.json().catch(() => null);
        // A newer request started: its answer wins, even if this one arrives later.
        if (ctrl.signal.aborted) return;
        if (res.ok && body?.success && body.data) {
          setLoaded({ url, data: body.data });
          setError(null);
        } else {
          const apiError = body?.error;
          fail(typeof apiError === 'string' ? apiError : (apiError?.message ?? LOAD_FAILED));
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) fail(LOAD_FAILED);
      })
      .finally(() => {
        if (inFlight.current !== ctrl) return;
        inFlight.current = null;
        setDoneUrl(url);
        setReloading(false);
      })
      .then(() => (latest.current === done ? undefined : latest.current));
    latest.current = done;
    return done;
  }, [url]);

  // reload goes through this ref, so a reload from an older render's closure fetches the view on screen now.
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
    void load();
    return () => inFlight.current?.abort();
  }, [load]);

  // The page asked for is past the end (rows were deleted): go to the last page.
  const lastPage = data && data.page === page && data.page > data.pageCount ? data.pageCount : null;
  useEffect(() => {
    if (lastPage !== null) navigate({ page: lastPage });
  }, [lastPage, navigate]);

  const setPage = useCallback((nextPage: number) => navigate({ page: nextPage }), [navigate]);
  const reload = useCallback(
    (reloadOpts?: { silent?: boolean }) => {
      if (!reloadOpts?.silent) setReloading(true);
      return loadRef.current();
    },
    [],
  );

  return {
    items: data?.items ?? [],
    total: data?.total ?? 0,
    page,
    pageCount: data?.pageCount ?? 1,
    pageSize: data?.pageSize ?? pageSize,
    meta: data?.meta,
    query,
    setQuery,
    setPage,
    // Covers the hop to the last page, so the empty overshoot page never shows as "No results".
    loading: doneUrl !== url || reloading || lastPage !== null,
    error,
    reload,
    viewKey: url,
  };
}
