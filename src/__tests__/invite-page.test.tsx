/**
 * @jest-environment jsdom
 */
const mockIsLive = jest.fn<Promise<boolean>, [string]>();
const mockEmailOn = jest.fn(() => true);
jest.mock('@/services/invite', () => ({ inviteService: { isLive: mockIsLive } }));
jest.mock('@/lib/email', () => ({ isEmailConfigured: () => mockEmailOn() }));
const mockLogWarn = jest.fn();
jest.mock('@/lib/logger', () => ({ createLogger: () => ({ warn: (...args: unknown[]) => mockLogWarn(...args) }) }));

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import InvitePage from '@/app/(auth)/invite/[token]/page';

const TOKEN = 'a'.repeat(43);

async function openLink(): Promise<void> {
  render(await InvitePage({ params: Promise.resolve({ token: TOKEN }) }));
}

function respond(status: number, body: unknown): void {
  global.fetch = jest.fn(async () => ({ ok: status < 400, status, json: async () => body })) as unknown as typeof fetch;
}

function submit(password = 'chosen-password'): void {
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Set password' }));
}

function expectDeadLinkView(): void {
  expect(screen.getByRole('alert').textContent).toContain('invalid, has expired or was already used');
  expect(screen.getByRole('link', { name: 'Request a new link' }).getAttribute('href')).toBe('/forgot-password');
  expect(screen.getByRole('link', { name: 'Back to sign in' }).getAttribute('href')).toBe('/login');
  expect(screen.queryByLabelText('Password')).toBeNull();
}

beforeEach(() => {
  jest.clearAllMocks();
  mockEmailOn.mockReturnValue(true);
});

describe('invite / reset link page', () => {
  it('shows the password form for a live link', async () => {
    mockIsLive.mockResolvedValue(true);
    await openLink();
    expect(mockIsLive).toHaveBeenCalledWith(TOKEN);
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Request a new link' })).toBeNull();
  });

  // The service answers false alike for unknown, expired and used links (invite-service.test.ts).
  it('shows the message and a link to request a new one, not the form, for a dead link', async () => {
    mockIsLive.mockResolvedValue(false);
    await openLink();
    expectDeadLinkView();
  });

  it('asks for a new link from whoever sent it, with no request button, while email is off', async () => {
    mockIsLive.mockResolvedValue(false);
    mockEmailOn.mockReturnValue(false);
    await openLink();
    expect(screen.getByRole('alert').textContent).toContain('Ask whoever sent it to you for a new one');
    expect(screen.queryByRole('link', { name: 'Request a new link' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to sign in' }).getAttribute('href')).toBe('/login');
    expect(screen.queryByLabelText('Password')).toBeNull();
  });

  it('shows the form when the check itself fails, leaving the final call to submit', async () => {
    mockIsLive.mockRejectedValue(new Error('db down'));
    await openLink();
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(mockLogWarn).toHaveBeenCalledWith('Invite link check failed', { error: 'Error: db down' });
  });

  it('swaps the form for the same message when the link dies before submit', async () => {
    mockIsLive.mockResolvedValue(true);
    await openLink();
    respond(400, { success: false, error: { code: 'INVALID_LINK', message: 'This link is invalid, has expired or was already used' } });
    submit();
    await screen.findByRole('link', { name: 'Request a new link' });
    expectDeadLinkView();
  });

  it('keeps the form and shows any other error inline', async () => {
    mockIsLive.mockResolvedValue(true);
    await openLink();
    respond(429, { success: false, error: { code: 'RATE_LIMITED', message: 'Too many attempts' } });
    submit();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Too many attempts'));
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Request a new link' })).toBeNull();
  });
});
