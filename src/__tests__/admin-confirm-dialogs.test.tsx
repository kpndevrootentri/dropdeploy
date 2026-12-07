/**
 * @jest-environment jsdom
 */
import { Suspense } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import AdminBatchPage from '@/app/(dashboard)/dashboard/admin/batches/[cohortId]/page';
import AdminDomainsPage from '@/app/(dashboard)/dashboard/admin/domains/page';
import AdminShowcasePage from '@/app/(dashboard)/dashboard/admin/showcase/page';
import { MaintenancePanel } from '@/components/admin/maintenance-panel';
import { ProjectDetailsDrawer } from '@/components/admin/project-details-drawer';

jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }));

let mutationReply: { ok: boolean; body: unknown };
/** A fake API: GETs answer with the first `gets` entry whose key starts the URL, every other method with `mutationReply`. */
function mockApi(gets: Record<string, unknown>): jest.Mock {
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET') return { ok: mutationReply.ok, json: async () => mutationReply.body };
    const key = Object.keys(gets).find((k) => url.startsWith(k));
    return { ok: true, json: async () => ({ success: true, data: key ? gets[key] : null }) };
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}
const mutations = (fetchMock: jest.Mock): unknown[][] =>
  fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET');
const confirmIn = async (name: string): Promise<void> => {
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name })); });
};
const cancel = async (): Promise<void> => {
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
};

beforeEach(() => {
  jest.clearAllMocks();
  mutationReply = { ok: true, body: { success: true, data: [] } };
});

describe('batch page', () => {
  const detail = {
    cohort: {
      id: 'c1', name: 'Batch 7', program: 'Web', startsAt: '2026-01-01T00:00:00.000Z', endsAt: '2099-01-01T00:00:00.000Z',
      joinCode: 'abc', joinOpen: true, archivedAt: null,
    },
    members: [{
      userId: 'u1', role: 'STUDENT', joinedAt: '2026-01-02T00:00:00.000Z', endedAt: null, projectCount: 1, passwordSet: true,
      user: { email: 'ada@entri.me', name: null },
    }],
    projects: [{ id: 'p1', name: 'shop', user: { email: 'ada@entri.me', name: null } }],
  };
  const renderPage = async (): Promise<jest.Mock> => {
    const fetchMock = mockApi({ '/api/admin/cohorts/c1': detail });
    await act(async () => {
      render(<Suspense><AdminBatchPage params={Promise.resolve({ cohortId: 'c1' })} /></Suspense>);
    });
    await screen.findByRole('heading', { name: 'Batch 7' });
    return fetchMock;
  };

  it('archives only once confirmed, and keeps a failure in the dialog', async () => {
    const fetchMock = await renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'Archive batch' }));
    expect(screen.getByRole('dialog', { name: 'Archive Batch 7?' }).textContent).toContain('mentors lose access');
    await cancel();
    expect(mutations(fetchMock)).toHaveLength(0);

    mutationReply = { ok: false, body: { error: { message: 'Batch is busy' } } };
    fireEvent.click(screen.getByRole('button', { name: 'Archive batch' }));
    await confirmIn('Archive batch');
    expect(screen.getByRole('alert').textContent).toBe('Batch is busy');
    expect(toast.error).not.toHaveBeenCalled();

    mutationReply = { ok: true, body: { success: true, data: {} } };
    await confirmIn('Archive batch');
    expect(mutations(fetchMock).at(-1)).toEqual(['/api/admin/cohorts/c1', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ archived: true }) })]);
    expect(toast.success).toHaveBeenCalledWith('Batch archived');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('ends a membership and removes a project only once confirmed', async () => {
    const fetchMock = await renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'End membership' }));
    expect(screen.getByRole('dialog', { name: "End ada@entri.me's membership?" })).toBeTruthy();
    await confirmIn('End membership');
    expect(mutations(fetchMock)).toEqual([['/api/admin/cohorts/c1/members/u1', expect.objectContaining({ method: 'DELETE' })]]);
    expect(toast.success).toHaveBeenCalledWith('Membership ended');

    fireEvent.click(screen.getByRole('button', { name: 'Remove from batch' }));
    expect(screen.getByRole('dialog', { name: 'Remove shop from Batch 7?' }).textContent).toContain('To take it out for good');
    await cancel();
    expect(mutations(fetchMock)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Remove from batch' }));
    await confirmIn('Remove from batch');
    expect(mutations(fetchMock).at(-1)).toEqual(['/api/admin/cohorts/c1/projects/p1', expect.objectContaining({ method: 'DELETE' })]);
    expect(toast.success).toHaveBeenCalledWith('Project removed from batch');
  });

  it('asks before a new join link and leaves the join link dialog open', async () => {
    const fetchMock = await renderPage();

    fireEvent.click(screen.getByRole('button', { name: /Join link/ }));
    fireEvent.click(screen.getByRole('button', { name: 'New link' }));
    expect(screen.getByRole('dialog', { name: 'Get a new join link?' })).toBeTruthy();
    expect(mutations(fetchMock)).toHaveLength(0);
    await confirmIn('Get new link');
    expect(mutations(fetchMock)).toEqual([['/api/admin/cohorts/c1/join-code', expect.objectContaining({ method: 'POST' })]]);
    expect(toast.success).toHaveBeenCalledWith('New join link ready');
    expect(screen.getByRole('dialog', { name: /Join link/ })).toBeTruthy();
  });
});

it('domains: removes a custom domain only once confirmed, and keeps a failure in the dialog', async () => {
  const domain = {
    id: 'd1', hostname: 'shop.example.com', status: 'ACTIVE', isPrimary: false, lastError: null, failureCount: 0,
    lastCheckedAt: null, verifiedAt: null, createdAt: '2026-11-01T00:00:00.000Z',
    project: { id: 'p1', name: 'shop', slug: 'shop', user: { email: 'ada@entri.me' } },
  };
  const fetchMock = mockApi({ '/api/admin/domains': [domain] });
  render(<AdminDomainsPage />);

  fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
  expect(screen.getByRole('dialog', { name: 'Remove shop.example.com from "shop"?' }).textContent).toContain('the owner must add and verify it again');
  await cancel();
  expect(mutations(fetchMock)).toHaveLength(0);

  mutationReply = { ok: false, body: { error: { message: 'Not found' } } };
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  await confirmIn('Remove domain');
  expect(screen.getByRole('alert').textContent).toBe('Not found');
  expect(toast.error).not.toHaveBeenCalled();

  mutationReply = { ok: true, body: { success: true, data: {} } };
  await confirmIn('Remove domain');
  expect(mutations(fetchMock).at(-1)).toEqual(['/api/admin/domains/d1', expect.objectContaining({ method: 'DELETE' })]);
  expect(toast.success).toHaveBeenCalledWith('Removed shop.example.com');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('showcase: asks before unpublishing, not before republishing', async () => {
  const entry = (projectId: string, name: string, isPublished: boolean) => ({
    projectId, shortDescription: '', isPublished, publishedAt: '2026-11-01T00:00:00.000Z', featured: false, viewCount: 0,
    project: { name, slug: name, user: { email: 'ada@entri.me' } },
  });
  const fetchMock = mockApi({ '/api/admin/showcase': [entry('p1', 'live-site', true), entry('p2', 'hidden-site', false)] });
  render(<AdminShowcasePage />);

  fireEvent.click(await screen.findByRole('button', { name: 'Unpublish' }));
  expect(screen.getByRole('dialog', { name: 'Unpublish "live-site" from Explore?' })).toBeTruthy();
  await cancel();
  expect(mutations(fetchMock)).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Unpublish' }));
  await confirmIn('Unpublish');
  expect(mutations(fetchMock)).toEqual([['/api/admin/showcase/p1', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ isPublished: false }) })]]);
  expect(screen.queryByRole('dialog')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Republish' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  await waitFor(() => expect(mutations(fetchMock).at(-1)).toEqual(['/api/admin/showcase/p2', expect.objectContaining({ body: JSON.stringify({ isPublished: true }) })]));
});

it('maintenance: runs a cleanup only once confirmed, and keeps a failure in the dialog', async () => {
  const fetchMock = mockApi({ '/api/admin/maintenance/orphans': [{ name: 'dropdeploy-old', slug: 'old', state: 'exited' }] });
  render(<MaintenancePanel />);

  fireEvent.click(screen.getAllByRole('button', { name: 'Preview' })[0]);
  fireEvent.click(await screen.findByRole('button', { name: 'Clean up 1' }));
  const dialog = screen.getByRole('dialog', { name: 'Clean up orphaned containers?' });
  expect(dialog.textContent).toContain('Remove 1 orphaned project container(s): old.');
  expect(dialog.textContent).toContain('This cannot be undone.');
  await cancel();
  expect(mutations(fetchMock)).toHaveLength(0);

  mutationReply = { ok: false, body: { error: { message: 'Docker is unreachable' } } };
  fireEvent.click(screen.getByRole('button', { name: 'Clean up 1' }));
  await confirmIn('Clean up 1');
  expect(screen.getByRole('alert').textContent).toBe('Docker is unreachable');
  expect(toast.error).not.toHaveBeenCalled();

  mutationReply = { ok: true, body: { success: true, data: [{ id: 'old', ok: true }] } };
  await confirmIn('Clean up 1');
  expect(mutations(fetchMock).at(-1)).toEqual(['/api/admin/maintenance/orphans', expect.objectContaining({ method: 'POST', body: JSON.stringify({ slugs: ['old'] }) })]);
  expect(toast.success).toHaveBeenCalledWith('Done: 1 cleaned up');
  expect(screen.queryByRole('dialog')).toBeNull();

  // The next preview does not reopen the dialog by itself.
  fireEvent.click(screen.getAllByRole('button', { name: 'Preview' })[0]);
  await screen.findByRole('button', { name: 'Clean up 1' });
  expect(screen.queryByRole('dialog')).toBeNull();
});

it("project details: removes a user's access only after Yes, and keeps the question up when it fails", async () => {
  const details = {
    envKeys: [], domains: [], usage: null, usageError: null,
    access: [{ id: 'a1', kind: 'USER', email: 'ada@entri.me', domain: null }],
  };
  const fetchMock = mockApi({ '/api/admin/projects/p1/details': details });
  render(<ProjectDetailsDrawer project={{ id: 'p1', name: 'shop', user: { email: 'owner@entri.me' } }} onClose={jest.fn()} />);

  fireEvent.click(await screen.findByRole('button', { name: 'Remove access for ada@entri.me' }));
  expect(screen.getByText('Remove access?')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
  expect(mutations(fetchMock)).toHaveLength(0);

  mutationReply = { ok: false, body: { error: { message: 'Not allowed' } } };
  fireEvent.click(screen.getByRole('button', { name: 'Remove access for ada@entri.me' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, remove access for ada@entri.me' })); });
  expect(toast.error).toHaveBeenCalledWith('Not allowed');
  expect(screen.getByText('Remove access?')).toBeTruthy();

  mutationReply = { ok: true, body: { success: true, data: {} } };
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, remove access for ada@entri.me' })); });
  expect(mutations(fetchMock).at(-1)).toEqual(['/api/admin/projects/p1/access/a1', expect.objectContaining({ method: 'DELETE' })]);
  expect(toast.success).toHaveBeenCalledWith('Removed ada@entri.me');
});

it('project details: holds every other Yes while one removal runs', async () => {
  const user = (id: string, email: string) => ({ id, kind: 'USER', email, domain: null });
  const fetchMock = mockApi({
    '/api/admin/projects/p1/details': { envKeys: [], domains: [], usage: null, usageError: null, access: [user('a1', 'ada@entri.me'), user('a2', 'bo@entri.me')] },
  });
  const answerGet = fetchMock.getMockImplementation()!;
  let finishDelete!: () => void;
  fetchMock.mockImplementation((url: string, init?: RequestInit) => (init?.method === 'DELETE'
    ? new Promise((resolve) => { finishDelete = () => resolve({ ok: true, json: async () => ({ success: true, data: {} }) }); })
    : answerGet(url, init)));
  render(<ProjectDetailsDrawer project={{ id: 'p1', name: 'shop', user: { email: 'owner@entri.me' } }} onClose={jest.fn()} />);

  fireEvent.click(await screen.findByRole('button', { name: 'Remove access for ada@entri.me' }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove access for bo@entri.me' }));
  const boYes = (): HTMLButtonElement => screen.getByRole('button', { name: 'Yes, remove access for bo@entri.me' });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, remove access for ada@entri.me' })); });
  expect(boYes().disabled).toBe(true);

  await act(async () => { finishDelete(); });
  expect(boYes().disabled).toBe(false);
});
