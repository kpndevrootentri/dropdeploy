/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { GitProviderPanel } from '@/components/features/git-provider-panel';

beforeEach(() => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ success: true, data: [] }) })) as unknown as typeof fetch;
});

describe('GitProviderPanel: blocked sign-in popup', () => {
  it('says the popup was blocked and lets the user try again', async () => {
    jest.spyOn(window, 'open').mockReturnValue(null);
    render(<GitProviderPanel />);

    fireEvent.click(await screen.findByRole('button', { name: 'Connect GitHub' }));

    expect(screen.getByText('Your browser blocked the sign-in window. Allow pop-ups for this site and try again.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Connect GitHub' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText('Complete in popup…')).toBeNull();
  });
});

describe('GitProviderPanel: connected account', () => {
  it('offers Reconnect beside Disconnect, opening the same sign-in', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({ success: true, data: [{ id: 'g1', provider: 'GITHUB', username: 'me', avatarUrl: null, createdAt: '2026-01-01' }] }),
    })) as unknown as typeof fetch;
    const open = jest.spyOn(window, 'open').mockReturnValue({ closed: false } as Window);
    render(<GitProviderPanel />);

    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect GitHub' }));

    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeTruthy();
    expect(open).toHaveBeenCalledWith('/api/auth/github/connect?popup=1', 'connect_GITHUB', expect.any(String));
  });
});
