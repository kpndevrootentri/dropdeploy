/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { clearClientSession, getClientSession } from '@/lib/client-session';
import { DashboardNav } from '@/components/features/dashboard-nav';
import { ImpersonationBanner } from '@/components/features/impersonation-banner';
import SettingsPage from '@/app/(dashboard)/settings/page';
import { JoinForm } from '@/app/(auth)/join/[code]/join-form';
import LoginPage from '@/app/(auth)/login/page';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ push: mockPush, replace: jest.fn(), refresh: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
// The settings page's other cards load their own data.
jest.mock('@/components/features/git-provider-panel', () => ({ GitProviderPanel: () => null }));
jest.mock('@/components/settings/api-tokens-card', () => ({ ApiTokensCard: () => null }));

const user = { userId: 'u1', email: 'ada@example.com', role: 'USER', impersonating: false, inCohort: false };
const reply = (status: number, body: unknown) => ({ status, ok: status < 400, json: async () => body });
const sessionCalls = () => (global.fetch as jest.Mock).mock.calls.filter(([url]) => url === '/api/auth/session');

function mockFetch(session: unknown, status = 200): void {
  global.fetch = jest.fn(async (url: string) => {
    if (url === '/api/auth/session') return reply(status, { success: status < 400, data: session });
    if (url === '/api/auth/login') return reply(200, { success: true });
    if (url.startsWith('/api/cohorts/join/')) {
      return reply(200, { success: true, data: { name: 'Batch 1', program: 'Web', startsAt: '2026-01-01', endsAt: '2026-06-01' } });
    }
    return reply(404, {});
  }) as never;
}

beforeEach(() => {
  clearClientSession();
  mockPush.mockReset();
});

describe('getClientSession', () => {
  it('makes one request for concurrent callers and later ones', async () => {
    mockFetch(user);
    const [a, b] = await Promise.all([getClientSession(), getClientSession()]);
    expect(await getClientSession()).toEqual(user);
    expect(a).toEqual(user);
    expect(b).toBe(a);
    expect(sessionCalls()).toHaveLength(1);
  });

  it('shares a signed-out answer between concurrent callers but does not keep it', async () => {
    mockFetch(null);
    expect(await Promise.all([getClientSession(), getClientSession()])).toEqual([null, null]);
    expect(sessionCalls()).toHaveLength(1);
    mockFetch(user);
    expect(await getClientSession()).toEqual(user);
  });

  it('does not keep a non-OK response: the next caller fetches again', async () => {
    mockFetch(null, 500);
    await expect(getClientSession()).rejects.toThrow();
    mockFetch(user);
    expect(await getClientSession()).toEqual(user);
    expect(sessionCalls()).toHaveLength(1);
  });

  it('does not keep a network failure', async () => {
    global.fetch = jest.fn().mockRejectedValueOnce(new Error('offline')) as never;
    await expect(getClientSession()).rejects.toThrow('offline');
    mockFetch(user);
    expect(await getClientSession()).toEqual(user);
  });

  it('fetches again after clearClientSession', async () => {
    mockFetch({ ...user, email: 'old@example.com' });
    await getClientSession();
    clearClientSession();
    mockFetch(user);
    expect(await getClientSession()).toEqual(user);
    expect(sessionCalls()).toHaveLength(1);
  });

  it('does not let a failure from before clearClientSession drop the newer request', async () => {
    let fail: (e: Error) => void = () => {};
    global.fetch = jest.fn(() => new Promise((_, reject) => { fail = reject; })) as never;
    const old = getClientSession();
    clearClientSession();
    mockFetch(user);
    const fresh = getClientSession();
    fail(new Error('offline'));
    await expect(old).rejects.toThrow();
    await fresh;
    expect(getClientSession()).toBe(fresh);
  });
});

describe('session callers', () => {
  it('the header and the view-as banner share one request and both render it', async () => {
    mockFetch({ ...user, impersonating: true });
    render(<><ImpersonationBanner /><DashboardNav /></>);
    expect(await screen.findByRole('button', { name: 'Account menu for ada@example.com' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Viewing as ada@example.com');
    expect(sessionCalls()).toHaveLength(1);
  });

  it('the header shows Log in when signed out or when the request fails', async () => {
    mockFetch(null, 500);
    render(<DashboardNav />);
    expect(await screen.findByRole('button', { name: 'Log in' })).toBeTruthy();
  });

  it('the settings page shows the email and role, reusing the header request', async () => {
    mockFetch({ ...user, role: 'CONTRIBUTOR' });
    render(<><DashboardNav /><SettingsPage /></>);
    expect(await screen.findByDisplayValue('ada@example.com')).toBeTruthy();
    expect(screen.getByDisplayValue('Contributor')).toBeTruthy();
    expect(sessionCalls()).toHaveLength(1);
  });

  it('the join form offers to join as the signed-in user', async () => {
    mockFetch(user);
    render(<JoinForm code="abc" />);
    expect(await screen.findByText('Signed in as ada@example.com')).toBeTruthy();
  });

  it('logging in drops a session cached earlier, so later callers see the new user', async () => {
    mockFetch({ ...user, email: 'old@example.com' });
    expect(await getClientSession()).toMatchObject({ email: 'old@example.com' });
    mockFetch(user);
    render(<LoginPage />);
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ada@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(mockPush).toHaveBeenCalled());
    expect(await getClientSession()).toEqual(user);
  });
});
