/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EnvVarsPanel, type EnvVar } from '@/components/features/env-vars-panel';
import { NETWORK_ERROR } from '@/lib/utils';

const row = (over: Partial<EnvVar>): EnvVar => ({
  id: 'v1',
  key: 'API_KEY',
  environment: 'ALL',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

function mockApi(vars: EnvVar[], mutation: { ok: boolean; body?: unknown } = { ok: true, body: { success: true } }): jest.Mock {
  const fetchMock = jest.fn(async (_url: string, init?: RequestInit) =>
    !init?.method || init.method === 'GET'
      ? { ok: true, json: async () => ({ success: true, data: vars }) }
      : { ok: mutation.ok, json: async () => mutation.body },
  );
  global.fetch = fetchMock as never;
  return fetchMock;
}

const mutations = (fetchMock: jest.Mock): unknown[][] =>
  fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET');

describe('EnvVarsPanel', () => {
  it('asks before deleting, and Keep cancels without a request', async () => {
    const fetchMock = mockApi([row({})]);
    render(<EnvVarsPanel projectId="p1" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Delete API_KEY' }));
    expect(screen.getByText('Delete it?')).toBeTruthy();
    expect(mutations(fetchMock)).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(screen.queryByText('Delete it?')).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete API_KEY' })).toBeTruthy();
    expect(mutations(fetchMock)).toHaveLength(0);
  });

  it('deletes on confirm, then offers a redeploy that calls back', async () => {
    const fetchMock = mockApi([row({})]);
    const onRedeploy = jest.fn();
    render(<EnvVarsPanel projectId="p1" onRedeploy={onRedeploy} />);

    expect(screen.queryByText('Saved. Redeploy to apply.')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete API_KEY' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete API_KEY' }));

    expect(await screen.findByText('Saved. Redeploy to apply.')).toBeTruthy();
    expect(mutations(fetchMock)).toEqual([['/api/projects/p1/env-vars/v1', { method: 'DELETE' }]]);

    fireEvent.click(screen.getByRole('button', { name: 'Redeploy' }));
    expect(onRedeploy).toHaveBeenCalledTimes(1);
  });

  it('keeps the confirm open and shows the error when the delete fails, with no redeploy hint', async () => {
    mockApi([row({})], { ok: false, body: { error: { message: 'Not allowed' } } });
    render(<EnvVarsPanel projectId="p1" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Delete API_KEY' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete API_KEY' }));

    expect(await screen.findByText('Not allowed')).toBeTruthy();
    expect(screen.getByText('Delete it?')).toBeTruthy();
    expect(screen.queryByText('Saved. Redeploy to apply.')).toBeNull();
  });

  it('shows the hint without a button after an update when no redeploy is available', async () => {
    mockApi([row({})]);
    render(<EnvVarsPanel projectId="p1" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Update' }));
    fireEvent.change(screen.getByLabelText('New value for API_KEY'), { target: { value: 'new' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Saved. Redeploy to apply.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Redeploy' })).toBeNull();
  });

  it('tells an uploaded site that variables are not used, instead of asking for a redeploy', async () => {
    mockApi([row({})]);
    render(<EnvVarsPanel projectId="p1" isUpload />);

    fireEvent.click(await screen.findByRole('button', { name: 'Delete API_KEY' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete API_KEY' }));

    expect(await screen.findByText('Saved. Uploaded sites do not use environment variables.')).toBeTruthy();
    expect(screen.queryByText('Saved. Redeploy to apply.')).toBeNull();
  });

  it('shows the redeploy hint after adding a variable', async () => {
    mockApi([]);
    render(<EnvVarsPanel projectId="p1" onRedeploy={jest.fn()} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Add variable' }));
    fireEvent.change(screen.getByLabelText('Key'), { target: { value: 'token' } });
    fireEvent.change(screen.getByLabelText('Value'), { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(screen.getByText('Saved. Redeploy to apply.')).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Redeploy' })).toBeTruthy();
  });

  it('offers only the scopes deploys read, and notes an existing variable in another scope', async () => {
    mockApi([row({ id: 'v1', key: 'OLD_DEV', environment: 'DEVELOPMENT' }), row({ id: 'v2', key: 'LIVE', environment: 'PRODUCTION' })]);
    render(<EnvVarsPanel projectId="p1" />);

    expect(await screen.findByText('Development')).toBeTruthy();
    expect(screen.getAllByText('Deploys use only All and Production values, so this one is not applied.')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Add variable' }));
    const options = Array.from((screen.getByLabelText('Environment') as HTMLSelectElement).options).map((o) => o.value);
    expect(options).toEqual(['ALL', 'PRODUCTION']);
  });

  it('shows the network wording when the list load gets no answer', async () => {
    global.fetch = jest.fn().mockRejectedValue(new TypeError('Failed to fetch')) as never;
    render(<EnvVarsPanel projectId="p1" />);
    expect(await screen.findByText(NETWORK_ERROR)).toBeTruthy();
  });

  it('has no reveal toggle, since values cannot be read back', async () => {
    mockApi([row({})]);
    render(<EnvVarsPanel projectId="p1" />);
    await screen.findByText('API_KEY');
    expect(screen.queryByRole('button', { name: /indicator/i })).toBeNull();
  });
});
