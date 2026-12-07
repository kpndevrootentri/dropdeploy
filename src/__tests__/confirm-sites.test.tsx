/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { AccessListPanel } from '@/components/features/access-list-panel';
import { NotificationsPanel } from '@/components/features/notifications-panel';
import { GitProviderPanel } from '@/components/features/git-provider-panel';
import { AddToBatchCard } from '@/components/features/add-to-batch-card';
import { ProjectBulkBar } from '@/components/admin/bulk-actions';
import { ApiTokensCard } from '@/components/settings/api-tokens-card';
import { DomainsPanel } from '@/components/features/domains-panel';

jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }));

/** A fake API: GETs answer with `list`, every other method with `mutation`. */
function mockApi(list: unknown, mutation: { ok: boolean; body: unknown } = { ok: true, body: { success: true, data: {} } }): jest.Mock {
  const fetchMock = jest.fn(async (_url: string, init?: RequestInit) =>
    !init?.method || init.method === 'GET'
      ? { ok: true, json: async () => ({ success: true, data: list }) }
      : { ok: mutation.ok, json: async () => mutation.body },
  );
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}
const mutations = (fetchMock: jest.Mock): unknown[][] =>
  fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET');

beforeEach(() => {
  jest.clearAllMocks();
});

describe('row removals ask inline first', () => {
  it('access removal: Keep sends nothing, Yes removes', async () => {
    const fetchMock = mockApi([{ id: 'a1', kind: 'DOMAIN', userId: null, domain: 'entri.me', email: null, createdAt: '2026-11-01T00:00:00.000Z' }]);
    render(<AccessListPanel projectId="p1" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Remove access for @entri.me' }));
    expect(screen.getByText('Remove access?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(mutations(fetchMock)).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Remove access for @entri.me' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, remove access for @entri.me' }));
    await waitFor(() => expect(mutations(fetchMock)).toEqual([['/api/projects/p1/access/a1', { method: 'DELETE' }]]));
  });

  it('notification hook delete: nothing until Yes, and the question stays when it fails', async () => {
    const hook = { id: 'h1', host: 'hooks.slack.com', kind: 'slack', events: ['deployment.failed'], lastStatus: null, lastAttemptAt: null };
    const fetchMock = mockApi([hook], { ok: false, body: { error: { message: 'Not allowed' } } });
    render(<NotificationsPanel projectId="p1" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Remove notification to hooks.slack.com' }));
    expect(mutations(fetchMock)).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, remove notification to hooks.slack.com' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Not allowed');
    expect(mutations(fetchMock)).toEqual([['/api/projects/p1/notifications/h1', { method: 'DELETE' }]]);
    expect(screen.getByText('Remove it?')).toBeTruthy();
  });

  it('Git disconnect: nothing until Yes, then the row offers Connect again', async () => {
    const fetchMock = mockApi([{ id: 'g1', provider: 'GITHUB', username: 'ada', avatarUrl: null, createdAt: '2026-11-01T00:00:00.000Z' }]);
    render(<GitProviderPanel />);

    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    expect(screen.getByText('Disconnect GitHub?')).toBeTruthy();
    expect(mutations(fetchMock)).toHaveLength(0);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, disconnect' })); });
    expect(mutations(fetchMock)).toEqual([['/api/git-providers/github', { method: 'DELETE' }]]);
    expect(screen.getByRole('button', { name: 'Connect GitHub' })).toBeTruthy();
    expect(screen.queryByText('Disconnect GitHub?')).toBeNull();
  });
});

describe('the existing two-step rows, now on the shared component', () => {
  it('token revoke: Keep sends nothing, Yes revokes', async () => {
    const token = { id: 't1', name: 'ci', prefix: 'ent_ab', scope: 'DEPLOY', createdAt: '2026-11-01T00:00:00.000Z', lastUsedAt: null, expiresAt: null, revokedAt: null };
    const fetchMock = mockApi({ tokens: [token] });
    render(<ApiTokensCard />);

    fireEvent.click(await screen.findByRole('button', { name: 'Revoke ci' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(mutations(fetchMock)).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Revoke ci' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, revoke' }));
    await waitFor(() => expect(mutations(fetchMock)).toEqual([['/api/tokens/t1', { method: 'DELETE' }]]));
  });

  it('token revoke: Yes stays busy until the reloaded list arrives, so it cannot run twice', async () => {
    const token = { id: 't1', name: 'ci', prefix: 'ent_ab', scope: 'DEPLOY', createdAt: '2026-11-01T00:00:00.000Z', lastUsedAt: null, expiresAt: null, revokedAt: null };
    let finishReload: (() => void) | undefined;
    let gets = 0;
    const fetchMock = jest.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') return { ok: true, json: async () => ({ success: true, data: {} }) };
      const reload = ++gets > 1;
      if (reload) await new Promise<void>((resolve) => { finishReload = resolve; });
      const tokens = [reload ? { ...token, revokedAt: '2026-12-01T00:00:00.000Z' } : token];
      return { ok: true, json: async () => ({ success: true, data: { tokens } }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<ApiTokensCard />);

    fireEvent.click(await screen.findByRole('button', { name: 'Revoke ci' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, revoke' }));
    await waitFor(() => expect(finishReload).toBeDefined());
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Revoking' }).disabled).toBe(true);

    await act(async () => { finishReload!(); });
    expect(screen.queryByText('Revoke it?')).toBeNull();
    expect(mutations(fetchMock)).toHaveLength(1);
  });

  it('domain removal: nothing until Yes, then it deletes', async () => {
    const domain = {
      id: 'd1', hostname: 'shop.example.com', status: 'ACTIVE', isPrimary: true, redirectToPrimary: false, isApex: false,
      verifiedAt: '2026-11-01T00:00:00.000Z', lastCheckedAt: null, lastError: null, createdAt: '2026-11-01T00:00:00.000Z', dnsRecords: [],
    };
    const fetchMock = mockApi([domain]);
    render(<DomainsPanel projectId="p1" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(screen.getByText('Remove it?')).toBeTruthy();
    expect(mutations(fetchMock)).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, remove' }));
    await waitFor(() => expect(mutations(fetchMock)).toEqual([['/api/projects/p1/domains/d1', { method: 'DELETE' }]]));
  });
});

describe('dialog confirms', () => {
  it('add to batch: shows the consent text and adds only once confirmed', async () => {
    const fetchMock = mockApi([{ role: 'STUDENT', cohort: { id: 'c1', name: 'Batch 7' } }], { ok: true, body: { success: true, data: { name: 'Batch 7' } } });
    const onAdded = jest.fn();
    render(<AddToBatchCard projectId="p1" cohortId={null} onAdded={onAdded} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Add to Batch 7' }));
    expect(screen.getByRole('dialog', { name: 'Add this project to Batch 7?' })).toBeTruthy();
    expect(screen.getByText(/Current and future mentors of Batch 7 can open this project's private site/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mutations(fetchMock)).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Add to Batch 7' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add to Batch 7' })); });
    expect(mutations(fetchMock)).toEqual([['/api/projects/p1/cohort', expect.objectContaining({ method: 'POST', body: JSON.stringify({ cohortId: 'c1' }) })]]);
    expect(onAdded).toHaveBeenCalledTimes(1);
    expect(screen.getByText('In a batch: its mentors can see this project.')).toBeTruthy();
  });

  it('add to batch: a failure stays in the dialog', async () => {
    mockApi([{ role: 'STUDENT', cohort: { id: 'c1', name: 'Batch 7' } }], { ok: false, body: { error: { message: 'Batch is archived' } } });
    const onAdded = jest.fn();
    render(<AddToBatchCard projectId="p1" cohortId={null} onAdded={onAdded} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Add to Batch 7' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add to Batch 7' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Batch is archived');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(onAdded).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('bulk delete: needs DELETE typed, then sends it and closes', async () => {
    const fetchMock = mockApi(null, { ok: true, body: { success: true, data: [{ id: 'p1', ok: true }] } });
    const onDone = jest.fn();
    render(<ProjectBulkBar selected={['p1']} names={new Map([['p1', 'shop']])} onChange={jest.fn()} onDone={onDone} />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByText('shop')).toBeTruthy();
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'Delete 1' });
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } });

    await act(async () => { fireEvent.click(confirm); });
    expect(mutations(fetchMock)).toEqual([['/api/admin/projects/bulk/delete', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ projectIds: ['p1'], confirm: 'DELETE' }),
    })]]);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('bulk stop and redeploy: Cancel sends nothing, Confirm runs it, a failure stays in the dialog', async () => {
    const fetchMock = mockApi(null, { ok: true, body: { success: true, data: [{ id: 'p1', ok: true }] } });
    const onDone = jest.fn();
    render(<ProjectBulkBar selected={['p1']} names={new Map([['p1', 'shop']])} onChange={jest.fn()} onDone={onDone} />);

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(screen.getByRole('dialog', { name: 'Stop 1 project container(s)?' })).toBeTruthy();
    expect(screen.getByText('shop')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mutations(fetchMock)).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop 1' })); });
    expect(mutations(fetchMock)).toEqual([['/api/admin/projects/bulk/stop', expect.objectContaining({ method: 'POST', body: JSON.stringify({ projectIds: ['p1'] }) })]]);
    expect(toast.success).toHaveBeenCalledWith('Stopped 1');
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();

    mockApi(null, { ok: false, body: { error: { message: 'Worker is down' } } });
    fireEvent.click(screen.getByRole('button', { name: 'Redeploy' }));
    expect(screen.getByRole('dialog', { name: 'Rebuild and redeploy 1 project(s)?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Redeploy 1' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Worker is down');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(toast.error).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});
