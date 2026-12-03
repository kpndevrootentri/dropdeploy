/**
 * @jest-environment jsdom
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { usePaginatedList } from '@/hooks/use-paginated-list';

// A tiny router: replace() changes only the query and re-renders without remounting, as in Next.
let mockQuery = '';
const mockListeners = new Set<() => void>();
const mockReplace = jest.fn((url: string) => {
  mockQuery = url.split('?')[1] ?? '';
  mockListeners.forEach((l) => l());
});
jest.mock('next/navigation', () => {
  const { useSyncExternalStore } = jest.requireActual('react');
  const subscribe = (l: () => void) => {
    mockListeners.add(l);
    return () => mockListeners.delete(l);
  };
  return {
    useSearchParams: () => new URLSearchParams(useSyncExternalStore(subscribe, () => mockQuery)),
    useRouter: () => ({ replace: mockReplace }),
    usePathname: () => '/list',
  };
});

// The fake endpoint answers 60 rows; each page holds one item named "<q>-<page>".
const pageOf = (url: string) => {
  const sp = new URL(url, 'http://localhost').searchParams;
  const page = Number(sp.get('page'));
  const pageSize = Number(sp.get('pageSize'));
  return { items: [`${sp.get('q')}-${page}`], total: 60, page, pageSize, pageCount: Math.ceil(60 / pageSize) };
};
const ok = (data: unknown) => ({ ok: true, json: async () => ({ success: true, data }) });
const fetchMock = jest.fn();

beforeEach(() => {
  mockQuery = '';
  mockReplace.mockClear();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string) => ok(pageOf(url)));
  global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(() => jest.useRealTimers());

const lastUrl = (): string => fetchMock.mock.calls.at(-1)?.[0];

it('reads the page and search from the URL and writes changes back, keeping other params', async () => {
  mockQuery = 'status=failed&page=2&q=bob';
  const { result } = renderHook(() => usePaginatedList<string>('/api/list', { params: { status: 'failed', role: undefined } }));
  expect(result.current.loading).toBe(true);
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(lastUrl()).toBe('/api/list?page=2&pageSize=25&q=bob&status=failed');
  expect(result.current).toMatchObject({ page: 2, query: 'bob', items: ['bob-2'], total: 60, pageCount: 3, pageSize: 25 });

  act(() => result.current.setPage(3));
  expect(mockReplace).toHaveBeenLastCalledWith('/list?status=failed&page=3&q=bob', { scroll: false });
  await waitFor(() => expect(result.current.items).toEqual(['bob-3']));

  // Page 1 is the default, so it leaves the URL.
  act(() => result.current.setPage(1));
  expect(mockQuery).toBe('status=failed&q=bob');
  await waitFor(() => expect(result.current.items).toEqual(['bob-1']));
});

it('debounces the search, keeps what is typed, and goes back to page 1', async () => {
  jest.useFakeTimers();
  mockQuery = 'page=2';
  const { result } = renderHook(() => usePaginatedList<string>('/api/list'));
  await act(async () => {});

  act(() => result.current.setQuery('an'));
  act(() => jest.advanceTimersByTime(200));
  act(() => result.current.setQuery('ann '));
  act(() => jest.advanceTimersByTime(299));
  expect(result.current.query).toBe('ann ');
  expect(mockQuery).toBe('page=2');

  act(() => jest.advanceTimersByTime(1));
  expect(mockQuery).toBe('q=ann');
  // The URL holds the trimmed search; the box keeps the trailing space the user is still typing after.
  expect(result.current.query).toBe('ann ');
  expect(result.current.page).toBe(1);
  await act(async () => {});
  expect(lastUrl()).toBe('/api/list?page=1&pageSize=25&q=ann');

  // A link to the bare URL clears the box, and the box does not write its old text back.
  act(() => mockReplace('/list'));
  expect(result.current.query).toBe('');
  await act(async () => jest.advanceTimersByTime(1000));
  expect(mockQuery).toBe('');
  expect(result.current.items).toEqual(['-1']);
});

it('merges the query the endpoint already has', async () => {
  const { result } = renderHook(() => usePaginatedList<string>('/api/list?cohortId=1', { params: { role: 'ADMIN' } }));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(lastUrl()).toBe('/api/list?cohortId=1&page=1&pageSize=25&q=&role=ADMIN');
});

it('goes back to page 1 when the filters change', async () => {
  mockQuery = 'page=3';
  const { result, rerender } = renderHook(
    ({ role }: { role?: string }) => usePaginatedList<string>('/api/list', { params: { role } }),
    { initialProps: {} },
  );
  await waitFor(() => expect(result.current.items).toEqual(['-3']));

  rerender({ role: 'ADMIN' });
  await waitFor(() => expect(mockQuery).toBe(''));
  await waitFor(() => expect(result.current.items).toEqual(['-1']));
  expect(lastUrl()).toBe('/api/list?page=1&pageSize=25&q=&role=ADMIN');
});

it('never lets an older answer overwrite a newer one', async () => {
  const pending: Array<{ signal: AbortSignal; answer: () => void }> = [];
  fetchMock.mockImplementation(
    (url: string, init: RequestInit) =>
      new Promise((resolve) => pending.push({ signal: init.signal!, answer: () => resolve(ok(pageOf(url))) })),
  );
  const { result } = renderHook(() => usePaginatedList<string>('/api/list'));
  act(() => result.current.setPage(2));
  expect(pending).toHaveLength(2);
  expect(pending[0].signal.aborted).toBe(true);

  await act(async () => pending[1].answer());
  expect(result.current.items).toEqual(['-2']);
  // The page-1 answer arrives last (this fake fetch ignores the abort).
  await act(async () => pending[0].answer());
  expect(result.current.items).toEqual(['-2']);
  expect(result.current.loading).toBe(false);
});

it('keeps the last good page on an error and shows the API message', async () => {
  const { result } = renderHook(() => usePaginatedList<string>('/api/list'));
  await waitFor(() => expect(result.current.items).toEqual(['-1']));

  fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({ success: false, error: { code: 'FORBIDDEN', message: 'Admins only' } }) });
  await act(() => result.current.reload());
  expect(result.current).toMatchObject({ error: 'Admins only', items: ['-1'], loading: false });

  fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({ error: 'Too many requests' }) });
  await act(() => result.current.reload());
  expect(result.current.error).toBe('Too many requests');

  fetchMock.mockResolvedValueOnce({ ok: false, json: async () => { throw new SyntaxError('not JSON'); } });
  await act(() => result.current.reload());
  expect(result.current.error).toBe('Failed to load the list');

  fetchMock.mockRejectedValueOnce(new TypeError('offline'));
  await act(() => result.current.reload());
  expect(result.current).toMatchObject({ error: 'Failed to load the list', items: ['-1'] });

  await act(() => result.current.reload());
  expect(result.current.error).toBeNull();
});

it('drops the old view when another page or filter fails to load', async () => {
  const { result, rerender } = renderHook(
    ({ status }: { status?: string }) => usePaginatedList<string>('/api/list', { params: { status } }),
    { initialProps: {} },
  );
  await waitFor(() => expect(result.current.items).toEqual(['-1']));

  fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({ success: false, error: { message: 'Admins only' } }) });
  act(() => result.current.setPage(2));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current).toMatchObject({ page: 2, items: [], total: 0, error: 'Admins only' });

  act(() => result.current.setPage(1));
  await waitFor(() => expect(result.current.items).toEqual(['-1']));

  // Pressing a filter whose request fails must not leave the unfiltered rows selectable.
  fetchMock.mockRejectedValueOnce(new TypeError('offline'));
  rerender({ status: 'failed' });
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current).toMatchObject({ items: [], total: 0, error: 'Failed to load the list' });
});

it('changes viewKey when the fetched view changes, not on a reload or a keystroke', async () => {
  jest.useFakeTimers();
  const { result, rerender } = renderHook(
    ({ role }: { role?: string }) => usePaginatedList<string>('/api/list', { params: { role } }),
    { initialProps: {} },
  );
  await act(async () => {});
  let key = result.current.viewKey;

  await act(() => result.current.reload({ silent: true }));
  act(() => result.current.setQuery('ann'));
  act(() => jest.advanceTimersByTime(299));
  expect(result.current.viewKey).toBe(key);

  act(() => jest.advanceTimersByTime(1));
  expect(result.current.viewKey).not.toBe(key);
  key = result.current.viewKey;

  act(() => result.current.setPage(2));
  expect(result.current.viewKey).not.toBe(key);
  key = result.current.viewKey;

  rerender({ role: 'ADMIN' });
  await act(async () => {});
  expect(result.current.viewKey).not.toBe(key);
});

it('reloads the view on screen, even when called from an older render', async () => {
  const { result } = renderHook(() => usePaginatedList<string>('/api/list'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  const staleReload = result.current.reload;
  act(() => result.current.setPage(2));
  await waitFor(() => expect(result.current.items).toEqual(['-2']));

  await act(() => staleReload({ silent: true }));
  expect(lastUrl()).toBe('/api/list?page=2&pageSize=25&q=');
  expect(result.current).toMatchObject({ items: ['-2'], loading: false });
});

it('a reload cancelled by a newer one resolves only once the newer rows land', async () => {
  const { result } = renderHook(() => usePaginatedList<string>('/api/list'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  const answers: Array<() => void> = [];
  fetchMock.mockImplementation(
    (url: string, init: RequestInit) =>
      new Promise((resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        answers.push(() => resolve(ok({ ...pageOf(url), items: ['fresh'] })));
      }),
  );
  let firstDone = false;
  act(() => void result.current.reload({ silent: true }).then(() => (firstDone = true)));
  act(() => void result.current.reload({ silent: true }));
  await act(() => new Promise((r) => setTimeout(r, 0)));
  expect(firstDone).toBe(false);

  act(() => answers[1]());
  await waitFor(() => expect(firstDone).toBe(true));
  expect(result.current.items).toEqual(['fresh']);
});

it('moves to the last page when the page asked for is past the end', async () => {
  mockQuery = 'q=x&page=5';
  const { result } = renderHook(() => usePaginatedList<string>('/api/list'));
  await waitFor(() => expect(mockQuery).toBe('q=x&page=3'));
  await waitFor(() => expect(result.current.items).toEqual(['x-3']));
  expect(result.current).toMatchObject({ page: 3, loading: false });
});

it('reloads silently for polling', async () => {
  const { result } = renderHook(() => usePaginatedList<string>('/api/list'));
  await waitFor(() => expect(result.current.loading).toBe(false));

  let answer = (): void => {};
  fetchMock.mockImplementationOnce((url: string) => new Promise((resolve) => { answer = () => resolve(ok(pageOf(url))); }));
  let done: Promise<void> = Promise.resolve();
  act(() => { done = result.current.reload({ silent: true }); });
  expect(result.current.loading).toBe(false);
  await act(async () => { answer(); await done; });

  fetchMock.mockImplementationOnce((url: string) => new Promise((resolve) => { answer = () => resolve(ok(pageOf(url))); }));
  act(() => { done = result.current.reload(); });
  expect(result.current.loading).toBe(true);
  await act(async () => { answer(); await done; });
  expect(result.current.loading).toBe(false);
});
