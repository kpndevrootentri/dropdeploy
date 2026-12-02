/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import AdminUsersPage from '@/app/(dashboard)/dashboard/admin/users/page';

// A tiny router: replace() changes only the query and re-renders without remounting, as in Next.
let mockQuery = '';
const mockListeners = new Set<() => void>();
jest.mock('next/navigation', () => {
  const { useSyncExternalStore } = jest.requireActual('react');
  const subscribe = (l: () => void) => { mockListeners.add(l); return () => mockListeners.delete(l); };
  return {
    useSearchParams: () => new URLSearchParams(useSyncExternalStore(subscribe, () => mockQuery)),
    useRouter: () => ({
      replace: (url: string) => {
        mockQuery = url.split('?')[1] ?? '';
        mockListeners.forEach((l) => l());
      },
    }),
    usePathname: () => '/dashboard/admin/users',
  };
});
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }));

// 30 users in pages of 25: each page shows one row, "<q or user>-<page>@entri.me". "nobody" matches no one.
const user = (email: string) => ({
  id: email, email, name: null, role: 'USER', projectQuota: 5, domainQuota: 1, suspendedAt: null,
  mustResetPassword: false, createdAt: '2026-11-01T00:00:00.000Z', _count: { projects: 0, customDomains: 0 },
});
const listUrls: string[] = [];

beforeEach(() => {
  mockQuery = '';
  listUrls.length = 0;
  jest.spyOn(window, 'confirm').mockReturnValue(true);
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method) return { ok: true, json: async () => ({ success: true, data: {} }) };
    listUrls.push(url);
    const sp = new URL(url, 'http://localhost').searchParams;
    const page = Number(sp.get('page'));
    const q = sp.get('q') ?? '';
    const total = q === 'nobody' ? 0 : 30;
    const items = total ? [user(`${q || 'user'}-${page}@entri.me`)] : [];
    return { ok: true, json: async () => ({ success: true, data: { items, total, page, pageSize: 25, pageCount: Math.max(1, Math.ceil(total / 25)) } }) };
  }) as unknown as typeof fetch;
});

it('asks the server for one page and pages with Next, dropping ticks on the page left behind', async () => {
  render(<AdminUsersPage />);
  expect(await screen.findByText('user-1@entri.me')).toBeTruthy();
  expect(listUrls).toEqual(['/api/admin/users?page=1&pageSize=25&q=']);
  expect(screen.getByText('Showing 1-25 of 30')).toBeTruthy();

  fireEvent.click(screen.getByRole('checkbox', { name: 'Select user-1@entri.me' }));
  expect(screen.getByText('1 selected')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  expect(screen.getByRole('table').getAttribute('aria-busy')).toBe('true');
  expect(await screen.findByText('user-2@entri.me')).toBeTruthy();
  expect(screen.getByRole('table').getAttribute('aria-busy')).toBe('false');
  expect(mockQuery).toBe('page=2');
  expect(screen.queryByText('1 selected')).toBeNull();
});

it('keeps ticks while the search is typed and drops them once the search view loads', async () => {
  render(<AdminUsersPage />);
  await screen.findByText('user-1@entri.me');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select user-1@entri.me' }));

  // "user" still returns user-1, so only the view change can clear the tick.
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search users' }), { target: { value: 'user' } });
  expect(screen.getByText('1 selected')).toBeTruthy();
  await waitFor(() => expect(listUrls.at(-1)).toBe('/api/admin/users?page=1&pageSize=25&q=user'));
  await waitFor(() => expect(screen.queryByText('1 selected')).toBeNull());
  expect(screen.getByText('user-1@entri.me')).toBeTruthy();
});

it('searches on the server and says when no one matches', async () => {
  render(<AdminUsersPage />);
  await screen.findByText('user-1@entri.me');

  fireEvent.change(screen.getByRole('searchbox', { name: 'Search users' }), { target: { value: 'nobody' } });
  expect(await screen.findByText('No users match your search.')).toBeTruthy();
  expect(listUrls.at(-1)).toBe('/api/admin/users?page=1&pageSize=25&q=nobody');
  expect(screen.queryByRole('navigation', { name: 'Pagination' })).toBeNull();
});

it('reloads the current page after an action', async () => {
  mockQuery = 'page=2';
  render(<AdminUsersPage />);
  const row = (await screen.findByText('user-2@entri.me')).closest('tr') as HTMLElement;

  fireEvent.click(within(row).getByRole('button', { name: /Delete/ }));
  await waitFor(() => expect(listUrls).toHaveLength(2));
  expect(listUrls[1]).toBe('/api/admin/users?page=2&pageSize=25&q=');
});
