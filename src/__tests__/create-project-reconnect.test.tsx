/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { CreateProjectForm } from '@/components/features/create-project-form';
import { browser } from '@/lib/fetch-or-login';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
}));
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }));

const RECONNECT = { code: 'GIT_RECONNECT_REQUIRED', message: 'Your GitHub connection has expired or was revoked. Reconnect GitHub to continue.' };

let detectReply: { status: number; body: unknown };
let fetchMock: jest.Mock;

beforeEach(() => {
  detectReply = { status: 409, body: { success: false, error: RECONNECT } };
  fetchMock = jest.fn(async (url: string) => {
    if (url === '/api/detect-type') {
      const { status, body } = detectReply;
      return { ok: status < 300, status, json: async () => body };
    }
    return { ok: true, status: 200, json: async () => ({ success: true, data: [{ provider: 'GITHUB', username: 'me', avatarUrl: null }] }) };
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(() => jest.restoreAllMocks());

async function pasteUrl(url = 'https://github.com/acme/private-site'): Promise<void> {
  render(<CreateProjectForm embedded />);
  await screen.findByText('@me');
  const input = screen.getByPlaceholderText('https://github.com/username/repo');
  fireEvent.change(input, { target: { value: url } });
  fireEvent.blur(input);
}

const detectCalls = () => fetchMock.mock.calls.filter(([url]) => url === '/api/detect-type').length;

it('offers Reconnect GitHub when detection is refused, then detects again once reconnected', async () => {
  const popup = { closed: false } as Window;
  const open = jest.spyOn(window, 'open').mockReturnValue(popup);
  await pasteUrl();

  expect(await screen.findByText(RECONNECT.message)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Reconnect GitHub' }));
  expect(open).toHaveBeenCalledWith('/api/auth/github/connect?popup=1', 'connect_GITHUB', expect.any(String));

  detectReply = { status: 200, body: { success: true, data: { type: 'REACT', confidence: 'high' } } };
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'oauth_success', provider: 'GITHUB' }, origin: window.location.origin, source: popup } as MessageEventInit));
  });

  expect(await screen.findByText('detected')).toBeTruthy();
  expect(screen.queryByText(RECONNECT.message)).toBeNull();
  expect(detectCalls()).toBe(2);
});

it('keeps Reconnect on screen while the URL is detected again, so a click that blurs the URL still lands', async () => {
  await pasteUrl();
  await screen.findByText(RECONNECT.message);
  let answer!: () => void;
  fetchMock.mockImplementationOnce(() => new Promise((resolve) => {
    answer = () => resolve({ ok: false, status: 409, json: async () => detectReply.body });
  }));

  fireEvent.blur(screen.getByPlaceholderText('https://github.com/username/repo'));
  expect(detectCalls()).toBe(2);
  expect(screen.getByRole('button', { name: 'Reconnect GitHub' })).toBeTruthy();
  await act(async () => answer());
  expect(screen.getByRole('button', { name: 'Reconnect GitHub' })).toBeTruthy();
});

it('shows a blocked sign-in window next to the Reconnect button', async () => {
  jest.spyOn(window, 'open').mockReturnValue(null);
  await pasteUrl();
  fireEvent.click(await screen.findByRole('button', { name: 'Reconnect GitHub' }));
  expect(within(screen.getByRole('alert')).getByText(/blocked the sign-in window/)).toBeTruthy();
});

it('picks the provider by host, so a github.com path naming gitlab.com still offers Reconnect GitHub', async () => {
  await pasteUrl('https://github.com/acme/gitlab.com-notes');
  expect(await screen.findByRole('button', { name: 'Reconnect GitHub' })).toBeTruthy();
});

it('sends a 401 from detection to login instead of offering Reconnect', async () => {
  const assign = jest.spyOn(browser, 'assign').mockImplementation(() => {});
  browser.leaving = undefined;
  detectReply = { status: 401, body: { success: false, error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } } };
  await pasteUrl();
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  expect(assign).toHaveBeenCalledWith('/login?from=%2F');
  expect(screen.queryByRole('button', { name: /Reconnect/ })).toBeNull();
});

it('shows no Reconnect for other detection failures', async () => {
  detectReply = { status: 500, body: { success: false, error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } } };
  await pasteUrl();
  await act(async () => { await Promise.resolve(); });
  expect(detectCalls()).toBe(1);
  expect(screen.queryByRole('button', { name: /Reconnect/ })).toBeNull();
  expect(screen.queryByText('An unexpected error occurred')).toBeNull();
});
