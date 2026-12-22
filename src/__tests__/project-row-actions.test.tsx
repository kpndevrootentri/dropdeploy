/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { DeploymentsPanel } from '@/components/features/project/deployments-panel';
import type { Deployment } from '@/components/features/project/types';
import { NETWORK_ERROR } from '@/lib/utils';

const deployment = (status: string, extra: Partial<Deployment> = {}): Deployment => ({
  id: 'd1', status, subdomain: null, containerPort: null, buildStep: null, failureReason: null, commitHash: null,
  startedAt: null, completedAt: null, createdAt: '2026-11-30T10:00:00.000Z', imageTag: null, rollbackOfId: null, ...extra,
});
/** Deployed but not live, with its image kept: shows both Roll back and Redeploy. */
const olderDeploy = deployment('DEPLOYED', { imageTag: 'img' });

function renderRow(dep: Deployment): jest.Mock {
  const onRetried = jest.fn();
  const project = {
    id: 'p1', name: 'shop', cohortId: null, slug: 'shop', description: null, source: 'GITHUB', type: 'NODEJS',
    githubUrl: null, branch: 'main', isPrivate: false, useStaticHosting: false, autoDeploy: false, analytics: 'full' as const,
    createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-30T10:00:00.000Z', deployments: [dep], liveDeployment: null,
  };
  render(
    <DeploymentsPanel project={project} isInProgress={false} onRetried={onRetried} onDeploy={jest.fn()}
      deploying={false} deployMessage={null} deployError={null} />
  );
  return onRetried;
}

/** The row's button: the panel header has its own Redeploy, ahead of the rows. */
const rowButton = (name: string): HTMLButtonElement => screen.getAllByRole<HTMLButtonElement>('button', { name }).pop()!;

const reply = (ok: boolean, body: unknown) => ({ ok, json: async () => body });

/** Clicks a row action and waits for it; Roll back asks first, the others run on the first click. */
const press = async (name: string): Promise<void> => {
  if (name === 'Roll back') {
    fireEvent.click(rowButton(name));
    name = 'Yes, roll back';
  }
  await act(async () => { fireEvent.click(rowButton(name)); });
};

it.each([
  ['Cancel', deployment('QUEUED'), '/api/projects/p1/deployments/d1/cancel'],
  ['Retry', deployment('FAILED'), '/api/projects/p1/deployments/d1/retry'],
  ['Roll back', olderDeploy, '/api/projects/p1/deployments/d1/rollback'],
  ['Redeploy', olderDeploy, '/api/projects/p1/deploy'],
])('%s posts to its endpoint and refreshes on success', async (name, dep, path) => {
  global.fetch = jest.fn(async () => reply(true, { success: true })) as unknown as typeof fetch;
  const onRetried = renderRow(dep);
  await press(name);
  expect(global.fetch).toHaveBeenCalledWith(path, { method: 'POST' });
  expect(onRetried).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each([
  ['Cancel', deployment('QUEUED'), 'Cancel failed'],
  ['Retry', deployment('FAILED'), 'Retry failed'],
  ['Roll back', olderDeploy, 'Rollback failed'],
  ['Redeploy', olderDeploy, 'Redeploy failed'],
])('%s shows its own fallback when the server gives no message', async (name, dep, fallback) => {
  global.fetch = jest.fn(async () => reply(false, {})) as unknown as typeof fetch;
  renderRow(dep);
  await press(name);
  expect(screen.getByRole('alert').textContent).toBe(fallback);
});

it('shows the server message and does not refresh', async () => {
  global.fetch = jest.fn(async () => reply(false, { error: { message: 'Build quota reached' } })) as unknown as typeof fetch;
  const onRetried = renderRow(deployment('FAILED'));
  await act(async () => { fireEvent.click(rowButton('Retry')); });
  expect(screen.getByRole('alert').textContent).toBe('Build quota reached');
  expect(onRetried).not.toHaveBeenCalled();
});

it('shows the network message when the request gets no answer, and clears it on the next try', async () => {
  global.fetch = jest.fn()
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce(reply(true, { success: true })) as unknown as typeof fetch;
  const onRetried = renderRow(deployment('FAILED'));
  await act(async () => { fireEvent.click(rowButton('Retry')); });
  expect(screen.getByRole('alert').textContent).toBe(NETWORK_ERROR);
  expect(rowButton('Retry').disabled).toBe(false);

  await act(async () => { fireEvent.click(rowButton('Retry')); });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(onRetried).toHaveBeenCalledTimes(1);
});

it('disables the other actions while one runs, and spins only the running one', async () => {
  let answer!: (value: unknown) => void;
  global.fetch = jest.fn(() => new Promise((resolve) => { answer = resolve; })) as unknown as typeof fetch;
  const onRetried = renderRow(olderDeploy);

  fireEvent.click(rowButton('Roll back'));
  fireEvent.click(rowButton('Yes, roll back'));
  expect(rowButton('Rolling back…').disabled).toBe(true);
  expect(rowButton('Redeploy').disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Redeploying…' })).toBeNull();

  await act(async () => { answer(reply(true, { success: true })); });
  expect(rowButton('Roll back').disabled).toBe(false);
  expect(rowButton('Redeploy').disabled).toBe(false);
  expect(onRetried).toHaveBeenCalledTimes(1);
  expect(global.fetch).toHaveBeenCalledTimes(1);
});

it('asks before rolling back: Keep sends nothing, and the button comes back after a rollback', async () => {
  global.fetch = jest.fn(async () => reply(true, { success: true })) as unknown as typeof fetch;
  renderRow(olderDeploy);

  fireEvent.click(rowButton('Roll back'));
  expect(screen.getByText('Roll back to this one?')).toBeTruthy();
  fireEvent.click(rowButton('Keep'));
  expect(global.fetch).not.toHaveBeenCalled();

  await press('Roll back');
  expect(global.fetch).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Roll back to this one?')).toBeNull();
  expect(rowButton('Roll back')).toBeTruthy();
});
