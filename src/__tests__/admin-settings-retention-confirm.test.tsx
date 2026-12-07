/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import AdminSettingsPage from '@/app/(dashboard)/dashboard/admin/settings/page';

jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn(), info: jest.fn() } }));

const settings = {
  defaultProjectQuota: 5, defaultDomainQuota: 1, signupOpen: true, bannerMessage: null,
  proxyHitRetentionDays: 90, cohortsEnabled: false, publicRegistrationAllowed: true,
};
let patches: unknown[] = [];
let patchReply: { ok: boolean; body: unknown };

beforeEach(() => {
  jest.clearAllMocks();
  patches = [];
  patchReply = { ok: true, body: { success: true, data: settings } };
  global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'PATCH') return { ok: true, json: async () => ({ success: true, data: settings }) };
    patches.push(JSON.parse(String(init.body)));
    return { ok: patchReply.ok, json: async () => patchReply.body };
  }) as unknown as typeof fetch;
});

const saveRetention = async (days: string): Promise<void> => {
  render(<AdminSettingsPage />);
  fireEvent.change(await screen.findByLabelText('Keep proxy hits for (days)'), { target: { value: days } });
  fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
};

it('asks before lowering the retention and saves nothing when the admin cancels', async () => {
  await saveRetention('9');
  const dialog = screen.getByRole('dialog', { name: 'Lower proxy hit retention?' });
  expect(dialog.textContent).toContain('Proxy hits older than 9 days will be deleted');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(patches).toEqual([]);
});

it('saves a lowered retention once confirmed', async () => {
  await saveRetention('30');
  expect(patches).toEqual([]);
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save settings' })); });
  expect(patches).toEqual([{ proxyHitRetentionDays: 30 }]);
  expect(toast.success).toHaveBeenCalledWith('Settings saved');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('keeps the dialog open with the error when the save fails', async () => {
  patchReply = { ok: false, body: { error: { message: 'Minimum 7 days' } } };
  await saveRetention('30');
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save settings' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Minimum 7 days');
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(toast.error).not.toHaveBeenCalled();
});

it('does not ask when the retention goes up', async () => {
  await saveRetention('120');
  await waitFor(() => expect(patches).toEqual([{ proxyHitRetentionDays: 120 }]));
  expect(screen.queryByRole('dialog')).toBeNull();
});
