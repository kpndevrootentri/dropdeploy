// The typed-confirmation match, and the two routes that check a typed word accepting what the dialogs accept.
const mockSession = { userId: 'admin', email: 'admin@entri.me', role: 'CONTRIBUTOR', mustResetPassword: false };
jest.mock('@/lib/get-session', () => ({ getSession: async () => mockSession }));
const mockAdminService = {
  deleteProject: jest.fn(async () => undefined),
  redeployAll: jest.fn(async () => ({ concurrency: 1, eligible: [], skipped: [], results: [] })),
};
jest.mock('@/services/admin', () => ({ adminService: mockAdminService }));
jest.mock('@/services/admin/admin-tools.service', () => ({
  forEachItem: async (ids: string[], run: (id: string) => Promise<unknown>) => {
    for (const id of ids) await run(id);
    return ids.map((id) => ({ id, ok: true }));
  },
}));

import { NextRequest } from 'next/server';
import { matchesConfirmWord } from '@/lib/utils';
import { POST as bulkPost } from '@/app/api/admin/projects/bulk/[action]/route';
import { POST as redeployAllPost } from '@/app/api/admin/projects/redeploy-all/route';

const post = (path: string, body: unknown): NextRequest =>
  new NextRequest(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(body) });

beforeEach(() => jest.clearAllMocks());

describe('matchesConfirmWord', () => {
  it('ignores surrounding spaces and letter case', () => {
    expect(matchesConfirmWord('  My-Project ', 'my-project')).toBe(true);
    expect(matchesConfirmWord('delete', 'DELETE')).toBe(true);
    expect(matchesConfirmWord('Redeploy All\n', 'redeploy all')).toBe(true);
  });

  it('never matches blank input, and rejects a different word', () => {
    expect(matchesConfirmWord('', 'shop')).toBe(false);
    expect(matchesConfirmWord('   ', 'shop')).toBe(false);
    expect(matchesConfirmWord(undefined, 'shop')).toBe(false);
    expect(matchesConfirmWord('', '')).toBe(false);
    expect(matchesConfirmWord('shops', 'shop')).toBe(false);
    expect(matchesConfirmWord('my project', 'my-project')).toBe(false);
  });
});

describe('POST /api/admin/projects/bulk/delete', () => {
  const bulkDelete = (confirm?: string) =>
    bulkPost(post('/api/admin/projects/bulk/delete', { projectIds: ['p1'], confirm }), { params: Promise.resolve({ action: 'delete' }) });

  it.each(['DELETE', ' delete '])('deletes when %p is typed', async (confirm) => {
    const res = await bulkDelete(confirm);
    expect(res.status).toBe(200);
    expect(mockAdminService.deleteProject).toHaveBeenCalledWith('p1', 'admin');
  });

  it.each([undefined, '', 'remove'])('refuses %p without deleting anything', async (confirm) => {
    const res = await bulkDelete(confirm);
    expect(res.status).toBe(400);
    expect(mockAdminService.deleteProject).not.toHaveBeenCalled();
  });
});

describe('POST /api/admin/projects/redeploy-all', () => {
  const confirmRun = (confirm?: string) =>
    redeployAllPost(post('/api/admin/projects/redeploy-all', { dryRun: false, confirm, projectIds: ['p1'] }));

  it.each(['redeploy all', '  Redeploy ALL '])('queues when %p is typed', async (confirm) => {
    const res = await confirmRun(confirm);
    expect(res.status).toBe(200);
    expect(mockAdminService.redeployAll).toHaveBeenCalledWith({ type: undefined, source: undefined, projectIds: ['p1'] }, false);
  });

  it.each([undefined, '', 'redeploy'])('refuses %p without queuing', async (confirm) => {
    const res = await confirmRun(confirm);
    expect(res.status).toBe(400);
    expect(mockAdminService.redeployAll).not.toHaveBeenCalled();
  });
});
