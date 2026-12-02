// The admin Packages API: contributors only, and names travel in the body or a query param.
const mockSession = { userId: 'admin', email: 'admin@entri.me', role: 'CONTRIBUTOR', mustResetPassword: false };
jest.mock('@/lib/get-session', () => ({ getSession: async () => mockSession }));
const mockService = {
  list: jest.fn(async () => ({ builtIn: {}, rules: [], env: { blocked: [], allowed: [] }, blocked: [] })),
  add: jest.fn(async () => ({ id: 'r1' })),
  remove: jest.fn(async () => undefined),
};
jest.mock('@/services/package-rule/package-rule.service', () => ({ packageRuleService: mockService }));

import { NextRequest } from 'next/server';
import { GET, POST, DELETE } from '@/app/api/admin/packages/route';

const req = (method: string, path = '/api/admin/packages', body?: unknown): NextRequest =>
  new NextRequest(`http://localhost${path}`, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

beforeEach(() => {
  mockSession.role = 'CONTRIBUTOR';
  jest.clearAllMocks();
});

describe('/api/admin/packages', () => {
  it('refuses anyone but an admin, before touching the list', async () => {
    mockSession.role = 'USER';
    expect((await GET(req('GET'))).status).toBe(403);
    expect((await POST(req('POST', undefined, { name: 'evil', action: 'BLOCK' }))).status).toBe(403);
    expect((await DELETE(req('DELETE', '/api/admin/packages?name=evil'))).status).toBe(403);
    expect(mockService.list).not.toHaveBeenCalled();
    expect(mockService.add).not.toHaveBeenCalled();
    expect(mockService.remove).not.toHaveBeenCalled();
  });

  it('adds an entry for the signed-in admin', async () => {
    const res = await POST(req('POST', undefined, { name: '@acme/evil', action: 'BLOCK', reason: 'malware' }));
    expect(res.status).toBe(201);
    expect(mockService.add).toHaveBeenCalledWith('admin', { name: '@acme/evil', action: 'BLOCK', reason: 'malware' });
  });

  it("explains a bad name with the validator's message", async () => {
    const res = await POST(req('POST', undefined, { name: 'not a name', action: 'BLOCK' }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/npm or PyPI package name/);
    expect(mockService.add).not.toHaveBeenCalled();
  });

  it('removes a scoped name passed as a query param', async () => {
    expect((await DELETE(req('DELETE', `/api/admin/packages?name=${encodeURIComponent('@acme/evil')}`))).status).toBe(200);
    expect(mockService.remove).toHaveBeenCalledWith('admin', '@acme/evil');
    expect((await DELETE(req('DELETE'))).status).toBe(400);
  });
});
