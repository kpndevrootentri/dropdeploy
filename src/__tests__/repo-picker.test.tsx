/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RepoPicker } from '@/components/features/repo-picker';

const repo = (n: number) => ({
  id: String(n), name: `r${n}`, fullName: `me/r${n}`, url: `https://github.com/me/r${n}.git`,
  private: false, defaultBranch: 'main', description: null, updatedAt: new Date().toISOString(),
});
const RECONNECT = { code: 'GIT_RECONNECT_REQUIRED', message: 'Your GitHub connection has expired or was revoked. Reconnect GitHub to continue.' };

// Pages by "q:page". Page 2 repeats r2, which Load more must not show twice.
let pages: Record<string, { data: unknown[]; hasMore: boolean }>;
let refused: boolean;
const fetchMock = jest.fn(async (url: string) => {
  const params = new URL(url, 'http://localhost').searchParams;
  if (refused) return { ok: false, status: 409, json: async () => ({ success: false, error: RECONNECT }) };
  return { ok: true, status: 200, json: async () => ({ success: true, ...pages[`${params.get('q')}:${params.get('page')}`] }) };
});
const requested = () => fetchMock.mock.calls.map(([url]) => {
  const params = new URL(url, 'http://localhost').searchParams;
  return `${params.get('q')}:${params.get('page')}`;
});

beforeEach(() => {
  pages = {
    ':1': { data: [repo(1), repo(2)], hasMore: true },
    ':2': { data: [repo(2), repo(3)], hasMore: false },
    'web:1': { data: [repo(9)], hasMore: true },
    'web:2': { data: [repo(10)], hasMore: false },
  };
  refused = false;
  fetchMock.mockClear();
  global.fetch = fetchMock as unknown as typeof fetch;
});

const renderPicker = () => render(<RepoPicker provider="GITHUB" onSelect={jest.fn()} onBack={jest.fn()} />);

describe('RepoPicker', () => {
  it('Load more appends the next page once each, and goes away after a short page', async () => {
    renderPicker();
    await screen.findByText('me/r1');

    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByText('me/r3');

    expect(screen.getAllByText(/^me\/r\d$/).map((el) => el.textContent)).toEqual(['me/r1', 'me/r2', 'me/r3']);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(requested()).toEqual([':1', ':2']);
  });

  it('moves focus to the first added repo when the last page removes Load more', async () => {
    renderPicker();
    await screen.findByText('me/r1');
    // The picker focuses its search box 50 ms after mount; let that happen before moving focus.
    const search = screen.getByLabelText('Search GitHub repositories');
    await waitFor(() => expect(document.activeElement).toBe(search));
    const more = screen.getByRole('button', { name: 'Load more' });
    more.focus();
    fireEvent.click(more);
    await screen.findByText('me/r3');

    await waitFor(() => expect(document.activeElement).toBe(screen.getByText('me/r3').closest('button')));
  });

  it('a search starts again from page 1 and pages through that search', async () => {
    renderPicker();
    await screen.findByText('me/r1');
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByText('me/r3');

    fireEvent.change(screen.getByLabelText('Search GitHub repositories'), { target: { value: 'web' } });
    await screen.findByText('me/r9', undefined, { timeout: 3000 });
    expect(screen.queryByText('me/r1')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByText('me/r10');
    expect(requested()).toEqual([':1', ':2', 'web:1', 'web:2']);
  });

  const post = (data: unknown, init: { origin?: string; source?: unknown } = {}) => act(() => {
    window.dispatchEvent(new MessageEvent('message', { data, origin: window.location.origin, ...init } as MessageEventInit));
  });

  it('offers Reconnect GitHub for a refused token, opens the sign-in popup and reloads once connected', async () => {
    refused = true;
    const popup = { closed: false } as Window;
    const open = jest.spyOn(window, 'open').mockReturnValue(popup);
    renderPicker();

    expect(await screen.findByText(RECONNECT.message)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect GitHub' }));
    expect(open).toHaveBeenCalledWith('/api/auth/github/connect?popup=1', 'connect_GITHUB', expect.any(String));

    refused = false;
    post({ type: 'oauth_success', provider: 'GITHUB' }, { source: popup });
    await screen.findByText('me/r1');
    expect(screen.queryByText(RECONNECT.message)).toBeNull();
    // Skips the page 1 cached under the old token.
    expect(fetchMock.mock.calls.at(-1)?.[0]).toContain('refresh=1');
  });

  it('reloads when the sign-in popup closes without sending a message', async () => {
    refused = true;
    const popup = { closed: false };
    jest.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    renderPicker();
    await screen.findByText(RECONNECT.message);
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect GitHub' }));

    refused = false;
    popup.closed = true;
    await screen.findByText('me/r1', undefined, { timeout: 3000 });
    expect(fetchMock.mock.calls.at(-1)?.[0]).toContain('refresh=1');
  });

  it('ignores sign-in messages from any window but the popup it opened', async () => {
    refused = true;
    const popup = { closed: false } as Window;
    jest.spyOn(window, 'open').mockReturnValue(popup);
    renderPicker();
    await screen.findByText(RECONNECT.message);

    post({ type: 'oauth_error', error: 'before connect' }, { source: popup });
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect GitHub' }));
    post({ type: 'oauth_error', error: 'other origin' }, { source: popup, origin: 'https://evil.test' });
    post({ type: 'oauth_error', error: 'other window' }, { source: window });
    post(null, { source: popup });

    expect(screen.queryByText(/before connect|other origin|other window/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Connecting…' })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('shows no Reconnect button for other errors', async () => {
    global.fetch = jest.fn(async () => ({
      ok: false, status: 500, json: async () => ({ success: false, error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } }),
    })) as unknown as typeof fetch;
    renderPicker();
    await screen.findByText('An unexpected error occurred');
    expect(screen.queryByRole('button', { name: /Reconnect/ })).toBeNull();
  });
});
