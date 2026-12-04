/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { browser, fetchOrLogin } from '@/lib/fetch-or-login';
import { useFetchMutation } from '@/hooks/use-fetch-mutation';
import { NETWORK_ERROR } from '@/lib/utils';
import { ImpersonationBanner } from '@/components/features/impersonation-banner';

const reply = (status: number, body: unknown = {}) => ({ status, ok: status < 400, json: async () => body });
const flush = () => new Promise((r) => setTimeout(r, 0));

let assign: jest.SpyInstance;
beforeEach(() => {
  assign = jest.spyOn(browser, 'assign').mockImplementation(() => {});
  browser.leaving = undefined;
  window.history.pushState({}, '', '/projects/p1?tab=logs#build');
});
afterEach(() => jest.restoreAllMocks());

describe('fetchOrLogin', () => {
  it('signs out and sends the browser to /login with this page as from on a 401, and never settles', async () => {
    global.fetch = jest.fn(async (url: string) => reply(url === '/api/auth/impersonation/exit' ? 200 : 401)) as never;
    const settled = jest.fn();
    void fetchOrLogin('/api/projects').then(settled, settled);
    await flush();

    expect(global.fetch).toHaveBeenLastCalledWith('/api/auth/impersonation/exit', { method: 'POST' });
    expect(assign).toHaveBeenCalledWith('/login?from=%2Fprojects%2Fp1%3Ftab%3Dlogs%23build');
    expect(settled).not.toHaveBeenCalled();
  });

  it('still goes to /login when the sign-out request fails', async () => {
    global.fetch = jest.fn(async (url: string) => {
      if (url === '/api/auth/impersonation/exit') throw new Error('offline');
      return reply(401);
    }) as never;
    void fetchOrLogin('/api/projects');
    await flush();
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it('signs out only once when a second 401 lands after the first sign-out finished', async () => {
    global.fetch = jest.fn(async (url: string) => reply(url === '/api/auth/impersonation/exit' ? 200 : 401)) as never;
    void fetchOrLogin('/api/projects');
    await flush();
    void fetchOrLogin('/api/projects/p1');
    await flush();

    const exits = (global.fetch as jest.Mock).mock.calls.filter(([url]) => url === '/api/auth/impersonation/exit');
    expect(exits).toHaveLength(1);
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it.each([200, 400, 403, 404, 500])('returns a %i response as is without redirecting', async (status) => {
    global.fetch = jest.fn(async () => reply(status)) as never;
    const res = await fetchOrLogin('/api/projects', { method: 'POST' });
    expect(res.status).toBe(status);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(assign).not.toHaveBeenCalled();
  });
});

describe('useFetchMutation', () => {
  it('redirects on a 401 instead of showing the error', async () => {
    global.fetch = jest.fn(async (url: string) =>
      reply(url === '/api/auth/impersonation/exit' ? 200 : 401, { error: { message: 'Not authenticated' } }),
    ) as never;
    const { result } = renderHook(() => useFetchMutation());
    await act(async () => {
      void result.current.execute({ url: '/api/projects/p1/deploy', method: 'POST' });
      await flush();
    });
    expect(assign).toHaveBeenCalledWith('/login?from=%2Fprojects%2Fp1%3Ftab%3Dlogs%23build');
    expect(result.current.error).toBeNull();
  });

  it('shows the error of any other failure and stays on the page', async () => {
    global.fetch = jest.fn(async () => reply(429, { error: { message: 'Too many deploys' } })) as never;
    const { result } = renderHook(() => useFetchMutation());
    await act(async () => {
      expect(await result.current.execute({ url: '/api/projects/p1/deploy', method: 'POST' })).toBeNull();
    });
    expect(result.current.error).toBe('Too many deploys');
    expect(assign).not.toHaveBeenCalled();
  });

  it('adds the JSON Content-Type to a copy, leaving the caller headers as they were', async () => {
    global.fetch = jest.fn(async () => reply(200, {})) as never;
    const headers = { 'X-Upload': '1' };
    const { result } = renderHook(() => useFetchMutation());
    await act(async () => {
      await result.current.execute({ url: '/api/projects', method: 'POST', body: { name: 'a' }, headers });
    });
    expect(headers).toEqual({ 'X-Upload': '1' });
    expect(global.fetch).toHaveBeenCalledWith('/api/projects', expect.objectContaining({
      headers: { 'X-Upload': '1', 'Content-Type': 'application/json' },
    }));
  });

  it('says the server could not be reached when the request never gets an answer', async () => {
    global.fetch = jest.fn(async () => { throw new TypeError('Failed to fetch'); }) as never;
    const { result } = renderHook(() => useFetchMutation());
    await act(async () => {
      expect(await result.current.execute({ url: '/api/projects/p1/deploy', method: 'POST' })).toBeNull();
    });
    expect(result.current.error).toBe(NETWORK_ERROR);
  });
});

describe('ImpersonationBanner', () => {
  it('makes a 401 from a request in flight join its exit instead of sending a second one', async () => {
    global.fetch = jest.fn(async (url: string) => {
      if (url === '/api/auth/session') return reply(200, { data: { impersonating: true, email: 'user@example.com' } });
      return reply(url === '/api/auth/impersonation/exit' ? 200 : 401);
    }) as never;
    render(<ImpersonationBanner />);
    fireEvent.click(await screen.findByRole('button', { name: 'Exit' }));
    void fetchOrLogin('/api/projects/p1');
    await act(flush);

    const exits = (global.fetch as jest.Mock).mock.calls.filter(([url]) => url === '/api/auth/impersonation/exit');
    expect(exits).toHaveLength(1);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/dashboard/admin/users');
  });
});
