/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { SettingsPanel } from '@/components/features/project/settings-panel';
import type { ProjectDetail } from '@/components/features/project/types';
import { NETWORK_ERROR } from '@/lib/utils';
import { browser } from '@/lib/fetch-or-login';

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/components/features/notifications-panel', () => ({ NotificationsPanel: () => null }));
jest.mock('@/components/features/access-list-panel', () => ({ AccessListPanel: () => null }));
jest.mock('@/components/features/add-to-batch-card', () => ({ AddToBatchCard: () => null }));

const project = (extra: Partial<ProjectDetail> = {}): ProjectDetail => ({
  id: 'p1', name: 'shop', cohortId: null, slug: 'shop', description: null, source: 'GITHUB', type: 'NODEJS',
  githubUrl: null, branch: 'main', isPrivate: false, useStaticHosting: false, autoDeploy: false, analytics: 'full',
  createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-30T10:00:00.000Z', deployments: [], liveDeployment: null,
  ...extra,
});

const reply = (ok: boolean, body: unknown) => ({ ok, json: async () => body });
const respond = (...replies: unknown[]): jest.Mock => {
  const mock = jest.fn();
  for (const r of replies) mock.mockImplementationOnce(async () => (r instanceof Error ? Promise.reject(r) : r));
  global.fetch = mock as unknown as typeof fetch;
  return mock;
};
const switchFor = (name: string): HTMLElement => screen.getByRole('switch', { name });
const sentBody = (mock: jest.Mock): unknown => JSON.parse((mock.mock.calls[0][1] as RequestInit).body as string);

function renderPanel(p: ProjectDetail = project()): jest.Mock {
  const onUpdated = jest.fn();
  render(<SettingsPanel project={p} onUpdated={onUpdated} />);
  return onUpdated;
}

it('saves the general form, refreshes and says Saved', async () => {
  const fetchMock = respond(reply(true, { success: true }));
  const onUpdated = renderPanel();
  fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'shop-2' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save changes' })); });

  expect(fetchMock.mock.calls[0][0]).toBe('/api/projects/p1');
  expect((fetchMock.mock.calls[0][1] as RequestInit).method).toBe('PATCH');
  expect(sentBody(fetchMock)).toEqual({ name: 'shop-2', description: null, type: 'NODEJS', branch: 'main' });
  expect(onUpdated).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'Saved' })).toBeTruthy();
});

it('shows the server message on a failed save, or the save fallback, without refreshing', async () => {
  respond(reply(false, { error: { message: 'Name taken' } }), reply(false, {}));
  const onUpdated = renderPanel();
  fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'shop-2' } });

  for (const message of ['Name taken', 'Failed to save']) {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save changes' })); });
    expect(screen.getByRole('alert').textContent).toBe(message);
  }
  expect(onUpdated).not.toHaveBeenCalled();
});

it('reverts the privacy switch and shows the network message when the request gets no answer', async () => {
  const fetchMock = respond(new TypeError('Failed to fetch'));
  const onUpdated = renderPanel();
  await act(async () => { fireEvent.click(switchFor('Private URL')); });

  expect(sentBody(fetchMock)).toEqual({ isPrivate: true });
  expect(switchFor('Private URL').getAttribute('aria-checked')).toBe('false');
  expect(screen.getByRole('alert').textContent).toBe(NETWORK_ERROR);
  expect(onUpdated).not.toHaveBeenCalled();
});

it('sends a 401 to login instead of showing an error', async () => {
  const assign = jest.spyOn(browser, 'assign').mockImplementation(() => {});
  browser.leaving = undefined;
  respond({ ok: false, status: 401, json: async () => ({ error: { message: 'Not authenticated' } }) }, reply(true, {}));
  const onUpdated = renderPanel();
  await act(async () => { fireEvent.click(switchFor('Private URL')); });

  expect(assign).toHaveBeenCalledWith('/login?from=%2F');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(onUpdated).not.toHaveBeenCalled();
  assign.mockRestore();
});

it('keeps each error beside its own setting', async () => {
  respond(reply(false, {}), reply(false, { error: { message: 'Webhook refused' } }));
  renderPanel();
  await act(async () => { fireEvent.click(switchFor('Private URL')); });
  await act(async () => { fireEvent.click(switchFor('Deploy on push')); });

  expect(screen.getAllByRole('alert').map((el) => el.textContent)).toEqual(['Webhook refused', 'Failed to update']);
  expect(switchFor('Deploy on push').getAttribute('aria-checked')).toBe('false');
});

it('shows the GitLab webhook once auto-deploy is on, and refreshes', async () => {
  respond(reply(true, { success: true, data: { gitlabWebhook: { url: 'https://app.test/api/webhooks/gitlab/p1', secret: 's3cret' } } }));
  const onUpdated = renderPanel(project({ source: 'GITLAB' }));
  await act(async () => { fireEvent.click(switchFor('Deploy on push')); });

  expect(switchFor('Deploy on push').getAttribute('aria-checked')).toBe('true');
  expect(screen.getByText('s3cret')).toBeTruthy();
  expect(onUpdated).toHaveBeenCalledTimes(1);
});

it('keeps unsaved General edits when a privacy toggle refreshes the project', async () => {
  respond(reply(true, { success: true }));
  const onUpdated = jest.fn();
  const { rerender } = render(<SettingsPanel project={project()} onUpdated={onUpdated} />);
  fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'shop-2' } });
  await act(async () => { fireEvent.click(switchFor('Private URL')); });
  rerender(<SettingsPanel project={project({ isPrivate: true })} onUpdated={onUpdated} />);

  expect((screen.getByLabelText('Project name') as HTMLInputElement).value).toBe('shop-2');
  expect(switchFor('Private URL').getAttribute('aria-checked')).toBe('true');
});

it('selects the saved framework for every project type, Go included', () => {
  renderPanel(project({ type: 'GO' }));
  expect(screen.getByRole('button', { name: 'Go – Go' }).getAttribute('aria-pressed')).toBe('true');
});

it('loads the new server values into the General form after a refresh', () => {
  const { rerender } = render(<SettingsPanel project={project()} onUpdated={jest.fn()} />);
  rerender(<SettingsPanel project={project({ name: 'shop-renamed', branch: 'dev' })} onUpdated={jest.fn()} />);
  expect((screen.getByLabelText('Project name') as HTMLInputElement).value).toBe('shop-renamed');
  expect((screen.getByLabelText('Branch') as HTMLInputElement).value).toBe('dev');
});

it('enables Delete project once the name is typed, ignoring surrounding spaces and case', () => {
  renderPanel(project({ name: 'my-project' }));
  const field = screen.getByLabelText('Type my-project to confirm');
  const deleteButton = (): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('button', { name: 'Delete project' });

  expect(deleteButton().disabled).toBe(true);
  fireEvent.change(field, { target: { value: 'my-projec' } });
  expect(deleteButton().disabled).toBe(true);
  fireEvent.change(field, { target: { value: '  My-Project ' } });
  expect(deleteButton().disabled).toBe(false);
});

it('saves the analytics mode on change, and puts the saved one back when the save fails', async () => {
  const fetchMock = respond(reply(true, { success: true }), reply(false, { error: { message: 'Nope' } }));
  const onUpdated = renderPanel();
  const select = screen.getByLabelText('Analytics') as HTMLSelectElement;

  await act(async () => { fireEvent.change(select, { target: { value: 'off' } }); });
  expect(sentBody(fetchMock)).toEqual({ analytics: 'off' });
  expect(onUpdated).toHaveBeenCalledTimes(1);

  await act(async () => { fireEvent.change(select, { target: { value: 'server' } }); });
  expect(select.value).toBe('full');
  expect(screen.getByRole('alert').textContent).toBe('Nope');
});

it('lists the repo branches and still shows a saved branch that is not among them', async () => {
  respond(reply(true, { success: true, data: { defaultBranch: 'main', branches: ['main', 'dev'] } }));
  renderPanel(project({ githubUrl: 'https://github.com/acme/shop.git', branch: 'release' }));
  const field = await screen.findByRole('combobox', { name: 'Branch' }) as HTMLSelectElement;
  expect(field.value).toBe('release');
  expect([...field.options].map((o) => o.value)).toEqual(['release', 'main', 'dev', ' other']);
});
