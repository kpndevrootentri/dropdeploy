const mockSession = { userId: 'u1', email: 'u1@entri.me', role: 'USER', mustResetPassword: false };
jest.mock('@/lib/get-session', () => ({ getSession: async () => mockSession }));
const mockHub = {
  decide: jest.fn(async () => ({ reviewStatus: 'VERIFIED' })),
  updateProfile: jest.fn(async () => ({ handle: 'anjali' })),
  removeBadge: jest.fn(async () => ({ reviewStatus: 'DRAFT' })),
  isHandleAvailable: jest.fn(async () => true),
  status: jest.fn(async () => ({ canSubmit: false, reason: 'Make the project public before submitting it' })),
};
jest.mock('@/services/hub', () => ({ hubService: mockHub }));
const mockUpsert = jest.fn(async () => ({ id: 's1' }));
jest.mock('@/services/showcase/showcase.service', () => ({ showcaseService: { upsert: mockUpsert } }));

import { NextRequest } from 'next/server';
import { POST as decide } from '@/app/api/cohorts/[cohortId]/projects/[projectId]/review/route';
import { PUT as putProfile } from '@/app/api/auth/profile/route';
import { GET as checkHandle } from '@/app/api/auth/profile/handle/route';
import { DELETE as removeBadge } from '@/app/api/admin/showcase/[projectId]/badge/route';
import { GET as submitStatus } from '@/app/api/projects/[id]/showcase/submit/route';
import { PUT as putShowcase } from '@/app/api/projects/[id]/showcase/route';
import { HUB_CHECK_KEYS } from '@/lib/hub-checks';

const json = (url: string, method: string, body: unknown): NextRequest => new NextRequest(url, { method, body: JSON.stringify(body) });

describe('POST /api/cohorts/[cohortId]/projects/[projectId]/review', () => {
  const post = (body: unknown): Promise<Response> =>
    decide(json('http://localhost/api/cohorts/c1/projects/p1/review', 'POST', body), { params: Promise.resolve({ cohortId: 'c1', projectId: 'p1' }) });

  beforeEach(() => mockHub.decide.mockClear());

  it('passes a valid decision to the service as the signed-in mentor', async () => {
    expect((await post({ decision: 'verify', checks: HUB_CHECK_KEYS })).status).toBe(200);
    expect(mockHub.decide).toHaveBeenCalledWith('c1', 'p1', 'u1', { decision: 'verify', checks: HUB_CHECK_KEYS });
  });

  it.each([
    [{ decision: 'approve', checks: [] }],
    [{ decision: 'verify', checks: ['made-up'] }],
    [{ decision: 'changes', checks: [] }],
    [{ decision: 'changes', checks: [], note: '   ' }],
  ])('rejects %j with 400', async (body) => {
    expect((await post(body)).status).toBe(400);
    expect(mockHub.decide).not.toHaveBeenCalled();
  });
});

describe('PUT /api/auth/profile', () => {
  const put = (body: unknown): Promise<Response> => putProfile(json('http://localhost/api/auth/profile', 'PUT', body));

  beforeEach(() => mockHub.updateProfile.mockClear());

  it('lower-cases the handle and turns empty fields into null', async () => {
    expect((await put({ handle: 'Anjali-R', bio: '', name: ' Anjali ' })).status).toBe(200);
    expect(mockHub.updateProfile).toHaveBeenCalledWith('u1', { handle: 'anjali-r', bio: null, name: 'Anjali' });
  });

  it.each([[{ handle: 'ab' }], [{ handle: '-anjali' }], [{ handle: 'admin' }], [{ handle: 'explore' }], [{ bio: 'x'.repeat(281) }], [{ email: 'a@b.c' }]])(
    'rejects %j with 400',
    async (body) => {
      expect((await put(body)).status).toBe(400);
      expect(mockHub.updateProfile).not.toHaveBeenCalled();
    },
  );
});

describe('GET /api/auth/profile/handle', () => {
  it('checks a well-formed handle and rejects a malformed one', async () => {
    expect((await (await checkHandle(new NextRequest('http://localhost/api/auth/profile/handle?handle=anjali'))).json()).data).toEqual({ available: true });
    expect((await checkHandle(new NextRequest('http://localhost/api/auth/profile/handle?handle=A_B'))).status).toBe(400);
  });
});

describe('DELETE /api/admin/showcase/[projectId]/badge', () => {
  const del = (role: string): Promise<Response> => {
    mockSession.role = role;
    return removeBadge(new NextRequest('http://localhost/api/admin/showcase/p1/badge', { method: 'DELETE' }), { params: Promise.resolve({ projectId: 'p1' }) });
  };

  it('removes the badge for an admin and refuses everyone else', async () => {
    expect((await del('USER')).status).toBe(403);
    expect(mockHub.removeBadge).not.toHaveBeenCalled();
    expect((await del('CONTRIBUTOR')).status).toBe(200);
    expect(mockHub.removeBadge).toHaveBeenCalledWith('p1', 'u1');
  });
});

describe('GET /api/projects/[id]/showcase/submit', () => {
  it("returns the server's answer on whether Submit would work", async () => {
    const res = await submitStatus(new NextRequest('http://localhost/api/projects/p1/showcase/submit'), { params: Promise.resolve({ id: 'p1' }) });
    expect((await res.json()).data).toEqual({ canSubmit: false, reason: 'Make the project public before submitting it' });
    expect(mockHub.status).toHaveBeenCalledWith('p1', 'u1');
  });
});

describe('PUT /api/projects/[id]/showcase howBuilt', () => {
  const put = (over: object): Promise<Response> =>
    putShowcase(json('http://localhost/api/projects/p1/showcase', 'PUT', { shortDescription: 'A shop', tags: ['wordpress'], isPublished: true, ...over }), { params: Promise.resolve({ id: 'p1' }) });

  beforeEach(() => mockUpsert.mockClear());

  it.each([[{ howBuilt: 'My story' }, 'My story'], [{ howBuilt: null }, null], [{}, undefined]])('passes %j on', async (over, howBuilt) => {
    expect((await put(over)).status).toBe(200);
    expect(mockUpsert).toHaveBeenCalledWith('p1', 'u1', expect.objectContaining({ howBuilt }));
  });

  it.each([[42], [['a']], [{ a: 1 }], [false]])('rejects %j with 400', async (howBuilt) => {
    expect((await put({ howBuilt })).status).toBe(400);
    expect(mockUpsert).not.toHaveBeenCalled();
  });
});
