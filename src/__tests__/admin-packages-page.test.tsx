/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import AdminPackagesPage from '@/app/(dashboard)/dashboard/admin/packages/page';

jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }));

const rule = (name: string, action: 'BLOCK' | 'ALLOW') => ({
  id: `r-${name}`, name, action, reason: null, actorEmail: 'admin@entri.me', createdAt: '2026-12-01T00:00:00.000Z',
});

const lists = {
  builtIn: { 'npm: compromised': ['colors', 'event-stream'] },
  // old-built-in was allowed while it was built in; a later release dropped it from the list.
  rules: [rule('evil', 'BLOCK'), rule('old-built-in', 'ALLOW'), rule('event-stream', 'ALLOW')],
  env: { blocked: [], allowed: [] },
  blocked: ['colors', 'evil'],
};

let calls: { url: string; method: string; body?: unknown }[];
let failGet: boolean;

beforeEach(() => {
  calls = [];
  failGet = false;
  jest.clearAllMocks();
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (method === 'GET' && failGet) return { ok: false, status: 500, json: async () => ({ success: false, error: { message: 'Database is down' } }) };
    return { ok: true, json: async () => ({ success: true, data: method === 'GET' ? lists : {} }) };
  }) as unknown as typeof fetch;
});

describe('admin Packages page', () => {
  it('shows an allow left over from a dropped built-in name, with a Remove button', async () => {
    render(<AdminPackagesPage />);
    expect(await screen.findByText('No longer on the built-in list.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove old-built-in' }));
    await waitFor(() => expect(calls).toContainEqual({ url: '/api/admin/packages?name=old-built-in', method: 'DELETE', body: undefined }));
  });

  it('asks for an optional, capped reason in a dialog before allowing a built-in name', async () => {
    render(<AdminPackagesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /npm: compromised/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Allow colors' }));
    const reason = await screen.findByLabelText('Reason (optional)', { selector: 'textarea' });
    expect(reason.getAttribute('maxLength')).toBe('200');
    fireEvent.change(reason, { target: { value: 'Needed by an old CLI' } });
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(calls).toContainEqual({
      url: '/api/admin/packages', method: 'POST', body: { name: 'colors', action: 'ALLOW', reason: 'Needed by an old CLI' },
    }));
  });

  it('starts with the built-in groups closed and opens the ones a search matches', async () => {
    render(<AdminPackagesPage />);
    await screen.findByRole('button', { name: /npm: compromised/ });
    expect(screen.queryByRole('button', { name: 'Allow colors' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Search packages'), { target: { value: 'COL' } });
    expect(await screen.findByRole('button', { name: 'Allow colors' })).toBeTruthy();
  });

  it('lists an allowed built-in name with the admin changes, and Undo blocks it again', async () => {
    render(<AdminPackagesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Undo allow for event-stream' }));
    await waitFor(() => expect(calls).toContainEqual({ url: '/api/admin/packages?name=event-stream', method: 'DELETE', body: undefined }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('event-stream is blocked again'));
  });

  it('offers no second Allow for an admin allow the server blocks, and says it is not applied', async () => {
    const overridden = { ...lists, blocked: [...lists.blocked, 'event-stream'] };
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ success: true, data: overridden }) })) as unknown as typeof fetch;
    render(<AdminPackagesPage />);
    expect(await screen.findByText('Not applied: the server blocks it.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /npm: compromised/ }));
    await screen.findByRole('button', { name: 'Allow colors' });
    expect(screen.queryByRole('button', { name: 'Allow event-stream' })).toBeNull();
  });

  it('offers no Allow for a built-in name an admin or the server also blocks, and says why', async () => {
    const alsoBlocked = {
      ...lists,
      rules: [rule('colors', 'BLOCK')],
      env: { blocked: ['event-stream'], allowed: [] },
      blocked: ['colors', 'event-stream'],
    };
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ success: true, data: alsoBlocked }) })) as unknown as typeof fetch;
    render(<AdminPackagesPage />);
    fireEvent.click(await screen.findByRole('button', { name: /npm: compromised/ }));
    expect(screen.getByText('(Blocked, and an admin blocked it too. Remove that under Changed by admins first.)')).toBeTruthy();
    expect(screen.getByText('(Blocked on the server (BLOCKED_PACKAGES), which wins over this page.)')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Allow colors' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Allow event-stream' })).toBeNull();
  });

  it('keeps the lists on screen and toasts when a reload after a change fails', async () => {
    render(<AdminPackagesPage />);
    await screen.findByRole('button', { name: 'Remove evil' });
    failGet = true;
    fireEvent.click(screen.getByRole('button', { name: 'Remove evil' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Database is down'));
    expect(screen.getByRole('button', { name: 'Remove evil' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the error in place of the page when the first load fails', async () => {
    failGet = true;
    render(<AdminPackagesPage />);
    expect((await screen.findByRole('alert')).textContent).toBe('Database is down');
  });
});
