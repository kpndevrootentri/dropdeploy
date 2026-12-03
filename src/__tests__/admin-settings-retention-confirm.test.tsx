/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import AdminSettingsPage from '@/app/(dashboard)/dashboard/admin/settings/page';

jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn(), info: jest.fn() } }));

const settings = {
  defaultProjectQuota: 5, defaultDomainQuota: 1, signupOpen: true, bannerMessage: null,
  proxyHitRetentionDays: 90, cohortsEnabled: false, publicRegistrationAllowed: true,
};
let patches: unknown[] = [];

beforeEach(() => {
  patches = [];
  global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') patches.push(JSON.parse(String(init.body)));
    return { ok: true, json: async () => ({ success: true, data: settings }) };
  }) as unknown as typeof fetch;
});
afterEach(() => jest.restoreAllMocks());

const saveRetention = async (days: string): Promise<void> => {
  render(<AdminSettingsPage />);
  fireEvent.change(await screen.findByLabelText('Keep proxy hits for (days)'), { target: { value: days } });
  fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
};

it('asks before lowering the retention and saves nothing when the admin cancels', async () => {
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
  await saveRetention('9');
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('older than 9 days'));
  expect(patches).toEqual([]);
});

it('saves a lowered retention once confirmed', async () => {
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
  await saveRetention('30');
  await waitFor(() => expect(patches).toEqual([{ proxyHitRetentionDays: 30 }]));
  expect(confirm).toHaveBeenCalledTimes(1);
});

it('does not ask when the retention goes up', async () => {
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
  await saveRetention('120');
  await waitFor(() => expect(patches).toEqual([{ proxyHitRetentionDays: 120 }]));
  expect(confirm).not.toHaveBeenCalled();
});
