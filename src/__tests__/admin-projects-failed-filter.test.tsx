/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import AdminProjectsPage from '@/app/(dashboard)/dashboard/admin/projects/page';

// A tiny router: changing only the query re-renders the page without remounting it, as in Next.
let mockQuery = '';
const mockListeners = new Set<() => void>();
const mockNavigate = (url: string): void => {
  mockQuery = url.split('?')[1] ?? '';
  mockListeners.forEach((l) => l());
};
jest.mock('next/navigation', () => {
  const { useSyncExternalStore } = jest.requireActual('react');
  const subscribe = (l: () => void) => { mockListeners.add(l); return () => mockListeners.delete(l); };
  return {
    useSearchParams: () => new URLSearchParams(useSyncExternalStore(subscribe, () => mockQuery)),
    useRouter: () => ({ replace: mockNavigate }),
    usePathname: () => '/dashboard/admin/projects',
  };
});
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }));

const project = (id: string, name: string, status: string) => {
  const deployment = {
    id: `d-${id}`, status, createdAt: '2026-11-01T00:00:00.000Z', containerPort: null,
    buildStep: status === 'FAILED' ? 'BUILDING_IMAGE' : null,
    failureReason: status === 'FAILED' ? 'npm error Missing script: "build"' : null,
  };
  return {
    id, name, slug: name, type: 'STATIC', source: 'GITHUB', autoDeploy: false, stoppedAt: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    user: { id: 'u1', email: 'dev@entri.me', role: 'USER' },
    deployments: [deployment],
    // As the API sends it: the deployment being served, if any.
    liveDeployment: status === 'DEPLOYED' ? deployment : undefined,
  };
};

let rows: Array<ReturnType<typeof project> & { liveDeployment?: ReturnType<typeof project>['deployments'][number] }>;
// The total the fake endpoint reports, so a test can pretend more pages exist.
let total: number | undefined;
let bulkBody: unknown;
const fetchMock = jest.fn();
const listUrls = (): string[] => fetchMock.mock.calls.map(([url]) => url as string).filter((u) => u.startsWith('/api/admin/projects?'));

beforeEach(() => {
  // Opened from the System tab's "Review failed deploys" link.
  mockQuery = 'status=failed';
  rows = [project('p-failed', 'broken-site', 'FAILED'), project('p-live', 'ok-site', 'DEPLOYED')];
  total = undefined;
  bulkBody = undefined;
  fetchMock.mockReset();
  // A fake server: it filters and searches, and counts failed projects across the whole platform.
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/admin/projects/bulk/')) {
      bulkBody = JSON.parse(String(init?.body));
      return { ok: true, json: async () => ({ success: true, data: [{ id: 'p-failed', ok: true }] }) };
    }
    const sp = new URL(url, 'http://localhost').searchParams;
    const items = rows.filter((p) =>
      (sp.get('status') !== 'failed' || p.deployments[0].status === 'FAILED') && p.name.includes(sp.get('q') ?? '')
      && (!sp.get('type') || p.type === sp.get('type')));
    const page = Number(sp.get('page'));
    const pageSize = Number(sp.get('pageSize'));
    const count = total ?? items.length;
    return {
      ok: true,
      json: async () => ({
        success: true,
        data: { items, total: count, page, pageSize, pageCount: Math.max(1, Math.ceil(count / pageSize)), meta: { failedCount: 1, typeCounts: { STATIC: 2, WORDPRESS: 3 } } },
      }),
    };
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(() => {
  jest.useRealTimers();
  // Drop the per-test override so jsdom's own `document.hidden` getter answers again.
  delete (document as { hidden?: boolean }).hidden;
});

const setHidden = (hidden: boolean): void => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event('visibilitychange'));
};

it('opens filtered to projects whose latest deploy failed, filtered on the server', async () => {
  render(<AdminProjectsPage />);
  expect(await screen.findByText('broken-site')).toBeTruthy();
  expect(screen.queryByText('ok-site')).toBeNull();
  expect(screen.getByRole('button', { name: 'Failed (1)' }).getAttribute('aria-pressed')).toBe('true');
  expect(listUrls()).toEqual(['/api/admin/projects?page=1&pageSize=25&q=&status=failed']);
});

it('keeps the filter and the URL in step', async () => {
  render(<AdminProjectsPage />);
  await screen.findByText('broken-site');

  // The admin "Projects" tab links to the bare URL: the filter turns off.
  act(() => mockNavigate('/dashboard/admin/projects'));
  expect(await screen.findByText('ok-site')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Failed (1)' }).getAttribute('aria-pressed')).toBe('false');

  // The toggle writes the URL, so a reload or a copied link shows the same view; it goes back to page 1.
  act(() => mockNavigate('/dashboard/admin/projects?page=2&q=site'));
  fireEvent.click(screen.getByRole('button', { name: 'Failed (1)' }));
  expect(mockQuery).toBe('q=site&status=failed');
  await waitFor(() => expect(screen.queryByText('ok-site')).toBeNull());
});

it('clears the ticks when the filter changes, so a bulk action never reaches a row no longer shown', async () => {
  mockQuery = '';
  render(<AdminProjectsPage />);
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Select ok-site' }));
  expect(screen.getByText('1 selected')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Failed (1)' }));
  await waitFor(() => expect(screen.queryByText('ok-site')).toBeNull());
  expect(screen.queryByText('1 selected')).toBeNull();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select broken-site' }));

  const bar = screen.getByText('1 selected').parentElement!;
  fireEvent.click(within(bar).getByRole('button', { name: 'Redeploy' }));
  expect(bulkBody).toBeUndefined();
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Redeploy 1' }));
  await waitFor(() => expect(bulkBody).toEqual({ projectIds: ['p-failed'] }));
});

it('sends the typed word with a bulk delete, so the server checks it too', async () => {
  render(<AdminProjectsPage />);
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Select broken-site' }));
  fireEvent.click(within(screen.getByText('1 selected').parentElement!).getByRole('button', { name: 'Delete' }));
  fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } });
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete 1' }));
  await waitFor(() => expect(bulkBody).toEqual({ projectIds: ['p-failed'], confirm: 'DELETE' }));
});

it('searches and pages on the server, and select-all covers only the page shown', async () => {
  mockQuery = '';
  total = 30;
  render(<AdminProjectsPage />);
  await screen.findByText('ok-site');
  expect(screen.getByText('Showing 1-25 of 30')).toBeTruthy();

  fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
  expect(screen.getByText('2 selected')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  expect(mockQuery).toBe('page=2');
  await waitFor(() => expect(listUrls().at(-1)).toBe('/api/admin/projects?page=2&pageSize=25&q='));
  expect(screen.queryByText('2 selected')).toBeNull();

  fireEvent.change(screen.getByRole('searchbox', { name: 'Search projects' }), { target: { value: 'nothing-here' } });
  await waitFor(() => expect(listUrls().at(-1)).toBe('/api/admin/projects?page=1&pageSize=25&q=nothing-here'));
  total = undefined;
  expect(await screen.findByText('No projects match your search.')).toBeTruthy();
});

it('polls only the current page while one of its projects is building', async () => {
  jest.useFakeTimers();
  mockQuery = 'page=2';
  total = 30;
  rows = [project('p-build', 'busy-site', 'BUILDING')];
  render(<AdminProjectsPage />);
  await screen.findByText('busy-site');
  const before = listUrls().length;

  // Every 10 s, not every 3 s.
  await act(async () => { jest.advanceTimersByTime(9999); });
  expect(listUrls().length).toBe(before);
  await act(async () => { jest.advanceTimersByTime(1); });
  expect(listUrls().length).toBe(before + 1);
  expect(listUrls().at(-1)).toBe('/api/admin/projects?page=2&pageSize=25&q=');
});

it('skips the poll while the tab is hidden and refetches once when it is shown again', async () => {
  jest.useFakeTimers();
  rows = [project('p-build', 'busy-site', 'BUILDING')];
  mockQuery = '';
  render(<AdminProjectsPage />);
  await screen.findByText('busy-site');
  const before = listUrls().length;

  act(() => setHidden(true));
  await act(async () => { jest.advanceTimersByTime(30_000); });
  expect(listUrls().length).toBe(before);

  await act(async () => { setHidden(false); });
  expect(listUrls().length).toBe(before + 1);
  // The table stays as it is: a poll never dims it.
  expect(screen.getByRole('table').getAttribute('aria-busy')).toBe('false');
});

it('does not poll at all when nothing on the page is building, even when the tab is shown', async () => {
  jest.useFakeTimers();
  mockQuery = '';
  render(<AdminProjectsPage />);
  await screen.findByText('ok-site');
  const before = listUrls().length;

  await act(async () => { jest.advanceTimersByTime(30_000); setHidden(false); });
  expect(listUrls().length).toBe(before);
});

it.each([
  ['Stop', 'POST', '/api/admin/projects/p-live/stop', 'Stop'],
  ['Restart', 'POST', '/api/admin/projects/p-live/restart', null],
  ['Redeploy', 'POST', '/api/admin/projects/p-live/deploy', null],
  ['Delete', 'DELETE', '/api/admin/projects/p-live', 'Delete project'],
])('reloads the list silently after %s, keeping the row busy until the fresh rows arrive', async (label, method, actionUrl, confirmLabel) => {
  mockQuery = '';
  const server = fetchMock.getMockImplementation()!;
  let releaseList: (() => void) | null = null;
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === actionUrl) return { ok: true, json: async () => ({ success: true }) };
    // Hold the reload that follows the action, so the in-between state can be checked.
    if (releaseList === null && url.startsWith('/api/admin/projects?') && init?.method === undefined && listUrls().length > 1) {
      await new Promise<void>((resolve) => { releaseList = resolve; });
    }
    return server(url, init);
  });
  render(<AdminProjectsPage />);
  const row = (await screen.findByText('ok-site')).closest('tr')!;
  const before = listUrls().length;

  fireEvent.click(within(row).getByRole('button', { name: label }));
  if (confirmLabel) {
    // Stop and Delete ask first; Delete also wants the project's slug typed.
    if (label === 'Delete') fireEvent.change(screen.getByLabelText(/to confirm/), { target: { value: 'ok-site' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: confirmLabel }));
  }
  await waitFor(() => expect(listUrls().length).toBe(before + 1));
  expect(fetchMock).toHaveBeenCalledWith(actionUrl, { method });
  expect(screen.getByRole('table', { hidden: true }).getAttribute('aria-busy')).toBe('false');
  expect(screen.getByText('ok-site', { selector: 'td' })).toBeTruthy();
  // hidden: an open confirm dialog hides the page from the accessibility tree.
  expect(within(row).getByRole('button', { name: label, hidden: true }).hasAttribute('disabled')).toBe(true);

  await act(async () => { releaseList!(); });
  await waitFor(() => expect(within(row).getByRole('button', { name: 'Restart' }).hasAttribute('disabled')).toBe(false));
  expect(screen.getByRole('table').getAttribute('aria-busy')).toBe('false');
});

it('runs Stop and Delete only once confirmed, and Delete only with the project slug typed', async () => {
  mockQuery = '';
  rows = [{ ...project('p-live', 'ok-site', 'DEPLOYED'), slug: 'ok-site-a1' }];
  render(<AdminProjectsPage />);
  const row = (await screen.findByText('ok-site')).closest('tr')!;
  const actions = () => fetchMock.mock.calls.filter(([, init]) => init?.method);

  fireEvent.click(within(row).getByRole('button', { name: 'Stop' }));
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  fireEvent.click(within(row).getByRole('button', { name: 'Delete' }));
  const confirmDelete = within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete project' });
  expect(confirmDelete.hasAttribute('disabled')).toBe(true);
  fireEvent.change(screen.getByLabelText(/to confirm/), { target: { value: 'ok-site' } });
  expect(confirmDelete.hasAttribute('disabled')).toBe(true);
  fireEvent.change(screen.getByLabelText(/to confirm/), { target: { value: 'ok-site-a1' } });
  expect(confirmDelete.hasAttribute('disabled')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  expect(actions()).toHaveLength(0);
});

it('pauses the poll during a row action, so a tick cannot cut its reload short and free the row early', async () => {
  mockQuery = '';
  rows = [project('p-build', 'busy-site', 'BUILDING'), project('p-live', 'ok-site', 'DEPLOYED')];
  const server = fetchMock.getMockImplementation()!;
  let releaseList: (() => void) | null = null;
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/api/admin/projects/p-live/restart') return { ok: true, json: async () => ({ success: true }) };
    if (releaseList === null && url.startsWith('/api/admin/projects?') && listUrls().length > 1) {
      await new Promise<void>((resolve) => { releaseList = resolve; });
    }
    return server(url, init);
  });
  render(<AdminProjectsPage />);
  const row = (await screen.findByText('ok-site')).closest('tr')!;
  fireEvent.click(within(row).getByRole('button', { name: 'Restart' }));
  await waitFor(() => expect(releaseList).not.toBeNull());
  const before = listUrls().length;

  // Showing the tab polls; mid-action it must not.
  act(() => setHidden(false));
  expect(listUrls().length).toBe(before);
  expect(within(row).getByRole('button', { name: 'Restart' }).hasAttribute('disabled')).toBe(true);

  await act(async () => { releaseList!(); });
  await waitFor(() => expect(within(row).getByRole('button', { name: 'Restart' }).hasAttribute('disabled')).toBe(false));
  await act(async () => { setHidden(false); });
  expect(listUrls().length).toBe(before + 1);
});

it('says why the list is empty: the Failed filter, or no projects at all', async () => {
  rows = [project('p-live', 'ok-site', 'DEPLOYED')];
  render(<AdminProjectsPage />);
  expect(await screen.findByText('No project has a failed latest deploy.')).toBeTruthy();

  rows = [];
  act(() => mockNavigate('/dashboard/admin/projects'));
  expect(await screen.findByText('No projects found.')).toBeTruthy();
});

it('links the older live version and keeps Stop on when the newest deploy failed', async () => {
  mockQuery = '';
  const failed = project('p-failed', 'broken-site', 'FAILED');
  rows = [{ ...failed, liveDeployment: { ...failed.deployments[0], id: 'd-old', status: 'DEPLOYED', buildStep: null, failureReason: null } }];
  render(<AdminProjectsPage />);
  expect(await screen.findByText('Previous version still live.')).toBeTruthy();
  expect(screen.getByRole('link', { name: /broken-site/ })).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Stop' }) as HTMLButtonElement).disabled).toBe(false);
});

it('drops a failed deployment-history load once the refetch for a newer status succeeds', async () => {
  mockQuery = '';
  rows = [project('p-build', 'busy-site', 'BUILDING')];
  const server = fetchMock.getMockImplementation()!;
  let historyFails = true;
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/api/admin/projects/p-build/container') return { ok: true, json: async () => ({ success: true, data: null }) };
    if (url === '/api/admin/projects/p-build/deployments') {
      if (historyFails) return { ok: false, status: 500, json: async () => ({ success: false, error: { message: 'History unavailable' } }) };
      const deployment = { ...project('p-build', 'busy-site', 'DEPLOYED').deployments[0], startedAt: null, completedAt: null, commitHash: null, rollbackOfId: null };
      return { ok: true, json: async () => ({ success: true, data: [deployment] }) };
    }
    return server(url, init);
  });
  render(<AdminProjectsPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show details' }));
  expect(await screen.findByText('History unavailable')).toBeTruthy();

  // The build finishes; the next poll brings the new status, which loads the history again.
  historyFails = false;
  rows = [project('p-build', 'busy-site', 'DEPLOYED')];
  act(() => setHidden(true));
  await act(async () => { setHidden(false); });
  expect(await screen.findByRole('button', { name: 'View log' })).toBeTruthy();
  expect(screen.queryByText('History unavailable')).toBeNull();
});

it('filters by stack with per-stack counts, and sorts, both kept in the URL', async () => {
  mockQuery = 'page=2';
  render(<AdminProjectsPage />);
  await screen.findByText('ok-site');
  const stack = screen.getByRole('combobox', { name: 'Filter by stack' });
  // Most-used stack first, each with its platform-wide count.
  await waitFor(() => expect(within(stack).getAllByRole('option').map((o) => o.textContent)).toEqual(['All stacks (5)', 'WordPress (3)', 'Static (2)']));

  fireEvent.change(stack, { target: { value: 'WORDPRESS' } });
  expect(mockQuery).toBe('type=WORDPRESS');
  await waitFor(() => expect(screen.queryByText('ok-site')).toBeNull());
  expect(await screen.findByText('No WordPress projects.')).toBeTruthy();
  expect(listUrls().at(-1)).toBe('/api/admin/projects?page=1&pageSize=25&q=&type=WORDPRESS');

  fireEvent.change(screen.getByRole('combobox', { name: 'Sort projects' }), { target: { value: 'name' } });
  expect(mockQuery).toBe('type=WORDPRESS&sort=name');
  await waitFor(() => expect(listUrls().at(-1)).toBe('/api/admin/projects?page=1&pageSize=25&q=&type=WORDPRESS&sort=name'));

  // Back to the default order drops it from the URL.
  fireEvent.change(screen.getByRole('combobox', { name: 'Sort projects' }), { target: { value: 'newest' } });
  expect(mockQuery).toBe('type=WORDPRESS');
});

it('treats an unknown stack or sort in an old link as the default, so the request and the dropdowns agree', async () => {
  mockQuery = 'type=COBOL&sort=createdAt';
  render(<AdminProjectsPage />);
  await screen.findByText('ok-site');
  expect(listUrls()[0]).toBe('/api/admin/projects?page=1&pageSize=25&q=');
  expect((screen.getByRole('combobox', { name: 'Filter by stack' }) as HTMLSelectElement).value).toBe('');
  expect((screen.getByRole('combobox', { name: 'Sort projects' }) as HTMLSelectElement).value).toBe('newest');
  await waitFor(() => expect(within(screen.getByRole('combobox', { name: 'Filter by stack' })).getAllByRole('option')).toHaveLength(3));
});
