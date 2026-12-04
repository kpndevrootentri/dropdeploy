/**
 * @jest-environment jsdom
 */
jest.mock('next/navigation', () => ({ usePathname: () => '/dashboard' }));
jest.mock('sonner', () => ({ toast: { error: jest.fn() } }));

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { JoinForm } from '@/app/(auth)/join/[code]/join-form';
import { DashboardNav } from '@/components/features/dashboard-nav';
import { browser } from '@/lib/fetch-or-login';
import { NETWORK_ERROR as NETWORK } from '@/lib/utils';

const reply = (status: number, body: unknown = {}) => ({ status, ok: status < 400, json: async () => body });
const offline = () => Promise.reject(new TypeError('Failed to fetch'));

/** Answers GETs from `routes` by URL; every POST goes to `onPost`. */
function mockFetch(routes: Record<string, unknown>, onPost: () => Promise<unknown>): void {
  global.fetch = jest.fn(async (url: string, init?: RequestInit) =>
    init?.method === 'POST' ? onPost() : reply(200, routes[url]),
  ) as never;
}

let assign: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  browser.leaving = undefined;
  assign = jest.spyOn(browser, 'assign').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('join form', () => {
  const preview = { success: true, data: { name: 'Batch 7', program: 'Web', startsAt: '2026-01-01', endsAt: '2026-03-01' } };

  it('resets the button, shows the message and keeps the values when sign-up cannot reach the server', async () => {
    mockFetch({ '/api/cohorts/join/abc': preview, '/api/auth/session': { success: false } }, offline);
    render(<JoinForm code="abc" />);
    fireEvent.change(await screen.findByLabelText('Your name'), { target: { value: 'Asha' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'asha@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'long-enough' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account and join' }));

    expect((await screen.findByRole('alert')).textContent).toBe(NETWORK);
    expect((screen.getByRole('button', { name: 'Create account and join' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('asha@example.com');
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('long-enough');
  });

  it('resets the join button and shows the message when a signed-in join cannot reach the server', async () => {
    mockFetch({ '/api/cohorts/join/abc': preview, '/api/auth/session': { success: true, data: { email: 'asha@example.com' } } }, offline);
    render(<JoinForm code="abc" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Join this batch' }));

    expect((await screen.findByRole('alert')).textContent).toBe(NETWORK);
    expect((screen.getByRole('button', { name: 'Join this batch' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('dashboard nav log out', () => {
  async function logOut(onPost: () => Promise<unknown>): Promise<void> {
    mockFetch({ '/api/auth/session': { success: true, data: { userId: 'u1', email: 'asha@example.com' } } }, onPost);
    render(<DashboardNav />);
    fireEvent.keyDown(await screen.findByRole('button', { name: 'Account menu for asha@example.com' }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Log out' }));
  }

  it('goes to the home page once the server signs the session out', async () => {
    await logOut(async () => reply(200, { success: true }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/'));
    expect(global.fetch).toHaveBeenCalledWith('/api/auth/logout', { method: 'POST' });
    expect(toast.error).not.toHaveBeenCalled();
    expect(browser.leaving).toBeDefined();
  });

  it('says the user is still signed in and stays on the page when a gateway answers in place of the app', async () => {
    await logOut(async () => reply(502));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not reach Entrify, so you are still signed in. Check your connection and try again.'));
    expect(assign).not.toHaveBeenCalled();
    expect(browser.leaving).toBeUndefined();
  });

  it('says the user is still signed in, stays on the page and re-enables log out when the request never arrives', async () => {
    await logOut(offline);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not reach Entrify, so you are still signed in. Check your connection and try again.'));
    expect(assign).not.toHaveBeenCalled();
    expect(browser.leaving).toBeUndefined();

    fireEvent.keyDown(screen.getByRole('button', { name: 'Account menu for asha@example.com' }), { key: 'Enter' });
    const item = await screen.findByRole('menuitem', { name: 'Log out' });
    expect(item.getAttribute('aria-disabled')).toBeNull();
  });
});
