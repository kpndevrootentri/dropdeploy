/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import AdminUsersPage from '@/app/(dashboard)/dashboard/admin/users/page';
import { CreateUserDialog, ImportUsersDialog, QuotaDialog, ResetPasswordDialog } from '@/app/(dashboard)/dashboard/admin/users/user-dialogs';
import { NETWORK_ERROR } from '@/lib/utils';

// Counts renders of a per-row component, to see whether typing in a dialog re-renders the table.
let mockRowRenders = 0;
jest.mock('@/components/admin/bulk-actions', () => {
  const actual = jest.requireActual('@/components/admin/bulk-actions');
  return {
    ...actual,
    RowCheckbox: (props: Parameters<typeof actual.RowCheckbox>[0]) => {
      mockRowRenders++;
      return actual.RowCheckbox(props);
    },
  };
});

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
  jest.clearAllMocks();
  mockQuery = '';
  mockRowRenders = 0;
  listUrls.length = 0;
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
  fireEvent.change(await screen.findByLabelText('Type user-2@entri.me to confirm'), { target: { value: 'user-2@entri.me' } });
  fireEvent.click(screen.getByRole('button', { name: 'Delete user' }));
  await waitFor(() => expect(listUrls).toHaveLength(2));
  expect(listUrls[1]).toBe('/api/admin/users?page=2&pageSize=25&q=');
});

it('deletes a user only after the dialog is confirmed, and keeps the dialog open on a failure', async () => {
  render(<AdminUsersPage />);
  const row = (await screen.findByText('user-1@entri.me')).closest('tr') as HTMLElement;
  const deletes = () => (global.fetch as jest.Mock).mock.calls.filter(([, init]) => init?.method === 'DELETE');

  fireEvent.click(within(row).getByRole('button', { name: /Delete/ }));
  expect(screen.getByRole('dialog', { name: 'Delete user-1@entri.me?' })).toBeTruthy();
  // Deleting a user takes all their projects, so the email must be typed first.
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Delete user' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(deletes()).toHaveLength(0);

  const base = (global.fetch as jest.Mock).getMockImplementation()!;
  (global.fetch as jest.Mock).mockImplementation((url: string, init?: RequestInit) =>
    init?.method === 'DELETE'
      ? Promise.resolve({ ok: false, json: async () => ({ error: { message: 'Cannot delete the last admin' } }) })
      : base(url, init));
  fireEvent.click(within(row).getByRole('button', { name: /Delete/ }));
  fireEvent.change(screen.getByLabelText('Type user-1@entri.me to confirm'), { target: { value: 'user-1@entri.me' } });
  fireEvent.click(screen.getByRole('button', { name: 'Delete user' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Cannot delete the last admin');
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(deletes()).toEqual([['/api/admin/users/user-1@entri.me', { method: 'DELETE' }]]);
  expect(listUrls).toHaveLength(1);
  expect(toast.error).not.toHaveBeenCalled();
});

it('reloads in place after a row action, keeping the row spinner until the fresh rows arrive', async () => {
  render(<AdminUsersPage />);
  const row = (await screen.findByText('user-1@entri.me')).closest('tr') as HTMLElement;

  // Hold the reload open to look at the table while it runs.
  const listFetch = global.fetch as jest.Mock;
  const base = listFetch.getMockImplementation()!;
  let finishReload: () => void = () => {};
  listFetch.mockImplementation((url: string, init?: RequestInit) => {
    if (init?.method) return base(url, init);
    listUrls.push(url);
    return new Promise((resolve) => { finishReload = () => resolve(base(url)); });
  });

  fireEvent.click(within(row).getByRole('button', { name: /Sign out/ }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Sign out' }));
  await waitFor(() => expect(listUrls).toHaveLength(2));
  // The open dialog hides the page from the accessibility tree, hence `hidden`.
  expect(screen.getByRole('table', { hidden: true }).getAttribute('aria-busy')).toBe('false');
  expect(screen.getByText('user-1@entri.me')).toBeTruthy();
  expect(within(row).getByRole('button', { name: /Sign out/, hidden: true }).hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('dialog')).toBeTruthy();
  finishReload();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(within(row).getByRole('button', { name: /Sign out/ }).hasAttribute('disabled')).toBe(false);
});

it('keeps only the acting row busy until its action finishes', async () => {
  const listFetch = global.fetch as jest.Mock;
  const base = listFetch.getMockImplementation()!;
  const held: Record<string, () => void> = {};
  listFetch.mockImplementation((url: string, init?: RequestInit) => {
    if (init?.method) return new Promise((resolve) => { held[url] = () => resolve(base(url, init)); });
    listUrls.push(url);
    const items = [user('a@entri.me'), user('b@entri.me')];
    return Promise.resolve({ ok: true, json: async () => ({ success: true, data: { items, total: 2, page: 1, pageSize: 25, pageCount: 1 } }) });
  });
  render(<AdminUsersPage />);
  const signOut = (email: string) =>
    within(screen.getByText(email).closest('tr') as HTMLElement).getByRole('button', { name: /Sign out/, hidden: true });
  await screen.findByText('a@entri.me');

  fireEvent.click(signOut('a@entri.me'));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Sign out' }));
  await waitFor(() => expect(held['/api/admin/users/a@entri.me/sign-out']).toBeDefined());
  expect(signOut('a@entri.me').hasAttribute('disabled')).toBe(true);
  expect(signOut('b@entri.me').hasAttribute('disabled')).toBe(false);

  held['/api/admin/users/a@entri.me/sign-out']();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(signOut('a@entri.me').hasAttribute('disabled')).toBe(false);
});

it('asks before each one-click action and sends nothing when cancelled', async () => {
  render(<AdminUsersPage />);
  const row = (await screen.findByText('user-1@entri.me')).closest('tr') as HTMLElement;

  for (const [button, title] of [
    [/Promote/, 'Change role to CONTRIBUTOR?'],
    [/View as/, 'View the dashboard as user-1@entri.me?'],
    [/Sign out/, 'Sign "user-1@entri.me" out of every browser and the CLI?'],
    [/Suspend/, 'Suspend "user-1@entri.me"?'],
  ] as const) {
    fireEvent.click(within(row).getByRole('button', { name: button }));
    expect(screen.getByRole('dialog', { name: title })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  }
  expect((global.fetch as jest.Mock).mock.calls.filter(([, init]) => init?.method)).toHaveLength(0);
});

it('refreshes the search on screen when a slow action finishes after the search changed', async () => {
  const listFetch = global.fetch as jest.Mock;
  const base = listFetch.getMockImplementation()!;
  let finishAction: () => void = () => {};
  listFetch.mockImplementation((url: string, init?: RequestInit) =>
    init?.method ? new Promise((resolve) => { finishAction = () => resolve(base(url, init)); }) : base(url, init));
  render(<AdminUsersPage />);
  const row = (await screen.findByText('user-1@entri.me')).closest('tr') as HTMLElement;

  fireEvent.click(within(row).getByRole('button', { name: /Sign out/ }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Sign out' }));
  // The view can still change under the dialog, e.g. with the browser's Back button.
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search users', hidden: true }), { target: { value: 'ann' } });
  await screen.findByText('ann-1@entri.me');
  const fetched = listUrls.length;

  finishAction();
  await waitFor(() => expect(listUrls).toHaveLength(fetched + 1));
  expect(listUrls.at(-1)).toBe('/api/admin/users?page=1&pageSize=25&q=ann');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(screen.getByRole('table').getAttribute('aria-busy')).toBe('false'));
  expect(screen.getByText('ann-1@entri.me')).toBeTruthy();
  expect(screen.queryByText('user-1@entri.me')).toBeNull();
});

it('shows a failed row action in the dialog, not an alert or a toast', async () => {
  const alert = jest.spyOn(window, 'alert').mockImplementation(() => {});
  render(<AdminUsersPage />);
  const row = (await screen.findByText('user-1@entri.me')).closest('tr') as HTMLElement;
  const base = (global.fetch as jest.Mock).getMockImplementation()!;
  (global.fetch as jest.Mock).mockImplementation((url: string, init?: RequestInit) =>
    init?.method
      ? Promise.resolve({ ok: false, json: async () => ({ error: { message: 'Could not sign out' } }) })
      : base(url, init));

  fireEvent.click(within(row).getByRole('button', { name: /Sign out/ }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Sign out' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Could not sign out');
  expect(screen.getByRole('dialog')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  (global.fetch as jest.Mock).mockImplementation(() => Promise.reject(new Error('offline')));
  fireEvent.click(within(row).getByRole('button', { name: /Suspend/ }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Suspend' }));
  expect((await screen.findByRole('alert')).textContent).toBe(NETWORK_ERROR);
  expect(alert).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
  expect(listUrls).toHaveLength(1);
});

it('sends a role change as JSON and shows the API message, else the handler fallback, in the dialog', async () => {
  render(<AdminUsersPage />);
  const row = (await screen.findByText('user-1@entri.me')).closest('tr') as HTMLElement;
  const base = (global.fetch as jest.Mock).getMockImplementation()!;
  const failures = [
    { ok: false, status: 409, json: async () => ({ success: false, error: { message: 'Role is locked' } }) },
    { ok: false, status: 500, json: async () => { throw new SyntaxError('not JSON'); } },
  ];
  (global.fetch as jest.Mock).mockImplementation((url: string, init?: RequestInit) =>
    init?.method ? Promise.resolve(failures.shift()) : base(url, init));

  fireEvent.click(within(row).getByRole('button', { name: /Promote/ }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Change role' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Role is locked');
  expect(global.fetch).toHaveBeenCalledWith('/api/admin/users/user-1@entri.me/role', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'CONTRIBUTOR' }),
  });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  fireEvent.click(within(row).getByRole('button', { name: /View as/ }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'View as' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Could not view as this user');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(within(row).getByRole('button', { name: /View as/ }).hasAttribute('disabled')).toBe(false);
  expect(toast.error).not.toHaveBeenCalled();
  expect(listUrls).toHaveLength(1);
});

it('shows a dropped connection on a new invite link as a network error in the dialog', async () => {
  (global.fetch as jest.Mock).mockImplementation((_url: string, init?: RequestInit) => {
    if (init?.method) return Promise.reject(new TypeError('Failed to fetch'));
    const items = [{ ...user('new@entri.me'), mustResetPassword: true }];
    return Promise.resolve({ ok: true, json: async () => ({ success: true, data: { items, total: 1, page: 1, pageSize: 25, pageCount: 1 } }) });
  });
  render(<AdminUsersPage />);
  const row = (await screen.findByText('new@entri.me')).closest('tr') as HTMLElement;

  fireEvent.click(within(row).getByRole('button', { name: /Invite link/ }));
  expect(screen.getByRole('dialog', { name: 'Email new@entri.me a new invite link?' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Email new link' }));
  expect((await screen.findByRole('alert')).textContent).toBe(NETWORK_ERROR);
  expect(screen.getByRole('dialog')).toBeTruthy();
});

it('typing in a dialog does not re-render the user rows', async () => {
  render(<AdminUsersPage />);
  await screen.findByText('user-1@entri.me');

  fireEvent.click(screen.getByRole('button', { name: 'Create User' }));
  const email = await screen.findByLabelText('Email');
  const before = mockRowRenders;
  for (const value of ['a', 'ad', 'ada@entri.me']) fireEvent.change(email, { target: { value } });
  expect((email as HTMLInputElement).value).toBe('ada@entri.me');
  expect(mockRowRenders).toBe(before);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

  fireEvent.click(screen.getByRole('button', { name: 'Import Users' }));
  const emails = await screen.findByLabelText('Emails');
  const opened = mockRowRenders; // opening a dialog is a page change, so it may render rows; typing is not
  fireEvent.change(emails, { target: { value: 'one@entri.me\ntwo@entri.me' } });
  expect(screen.getByText('2 emails found')).toBeTruthy();
  expect(mockRowRenders).toBe(opened);
});

it('opens the quota dialog with the row values each time, and saves without the busy state', async () => {
  render(<AdminUsersPage />);
  const row = (await screen.findByText('user-1@entri.me')).closest('tr') as HTMLElement;

  fireEvent.click(within(row).getByRole('button', { name: /Quota/ }));
  const projects = (await screen.findByLabelText('Max projects')) as HTMLInputElement;
  expect(projects.value).toBe('5');
  fireEvent.change(projects, { target: { value: '9' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByLabelText('Max projects')).toBeNull());

  // A fresh form on reopen: the edit that was cancelled is gone.
  fireEvent.click(within(row).getByRole('button', { name: /Quota/ }));
  expect(((await screen.findByLabelText('Max projects')) as HTMLInputElement).value).toBe('5');
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(listUrls).toHaveLength(2));
  expect(global.fetch).toHaveBeenCalledWith('/api/admin/users/user-1@entri.me/quota', expect.objectContaining({
    method: 'PATCH', body: JSON.stringify({ projectQuota: 5, domainQuota: 1 }),
  }));
  expect(screen.getByRole('table').getAttribute('aria-busy')).toBe('false');
});

describe('user dialogs on their own', () => {
  const quotaUser = { id: 'u1', email: 'ada@entri.me', projectQuota: 5, domainQuota: 2 };

  it('QuotaDialog rejects a negative quota, then saves and closes', async () => {
    const onOpenChange = jest.fn();
    const onSaved = jest.fn();
    render(<QuotaDialog open onOpenChange={onOpenChange} user={quotaUser} onSaved={onSaved} />);

    fireEvent.change(screen.getByLabelText('Max custom domains'), { target: { value: '-1' } });
    fireEvent.submit(screen.getByLabelText('Max projects').closest('form') as HTMLFormElement);
    expect((await screen.findByRole('alert')).textContent).toBe('Max custom domains must be a whole number, 0 or more');
    expect(global.fetch).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Max custom domains'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(global.fetch).toHaveBeenCalledWith('/api/admin/users/u1/quota', expect.objectContaining({
      body: JSON.stringify({ projectQuota: 5, domainQuota: 0 }),
    }));
  });

  it('QuotaDialog keeps the dialog open and shows the server error', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({ ok: false, json: async () => ({ error: { message: 'Quota too high' } }) });
    const onOpenChange = jest.fn();
    const onSaved = jest.fn();
    render(<QuotaDialog open onOpenChange={onOpenChange} user={quotaUser} onSaved={onSaved} />);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Quota too high');
    expect(onSaved).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('CreateUserDialog shows the API message, else its own fallback, else a network error', async () => {
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: { message: 'User already exists' } }) })
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => { throw new SyntaxError('not JSON'); } })
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const onCreated = jest.fn();
    render(<CreateUserDialog open onOpenChange={jest.fn()} onCreated={onCreated} />);
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ada@entri.me' } });

    for (const message of ['User already exists', 'Failed to create user', NETWORK_ERROR]) {
      fireEvent.click(screen.getByRole('button', { name: 'Create User' }));
      await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(message));
    }
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('ResetPasswordDialog refreshes the row after it sets a generated password', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, data: { generatedPassword: 'pw-1234567' } }) });
    const onReset = jest.fn();
    render(<ResetPasswordDialog open onOpenChange={jest.fn()} user={quotaUser} onReset={onReset} />);

    fireEvent.click(screen.getByRole('button', { name: 'Generate password' }));
    await waitFor(() => expect(onReset).toHaveBeenCalledTimes(1));
    expect(global.fetch).toHaveBeenCalledWith('/api/admin/users/u1/reset-password', expect.objectContaining({ method: 'PATCH' }));
  });

  it('ResetPasswordDialog shows its own fallback, else a network error, when a reset link fails', async () => {
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => { throw new SyntaxError('not JSON'); } })
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<ResetPasswordDialog open onOpenChange={jest.fn()} user={quotaUser} onReset={jest.fn()} />);

    for (const message of ['Failed to create a reset link', NETWORK_ERROR]) {
      fireEvent.click(screen.getByRole('button', { name: 'Email them a reset link' }));
      await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(message));
    }
  });

  it('ImportUsersDialog sends each address once and shows what happened', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: true, data: { created: [{ email: 'one@entri.me', invitePath: '/invite/t1' }], skipped: ['two@entri.me'], invalid: [], emailing: true } }),
    });
    const onImported = jest.fn();
    render(<ImportUsersDialog open onOpenChange={jest.fn()} onImported={onImported} />);

    expect(screen.getByRole('button', { name: /Import\s+Users/ }).hasAttribute('disabled')).toBe(true);
    fireEvent.change(screen.getByLabelText('Emails'), { target: { value: 'email\nOne@entri.me\none@entri.me, two@entri.me' } });
    expect(screen.getByText('2 emails found')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Import 2 Users' }));

    expect(await screen.findByText('Already existed, not changed')).toBeTruthy();
    expect(screen.getByText('two@entri.me')).toBeTruthy();
    expect(onImported).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledWith('/api/admin/users/bulk', expect.objectContaining({
      body: JSON.stringify({ emails: ['one@entri.me', 'two@entri.me'] }),
    }));
  });
});
