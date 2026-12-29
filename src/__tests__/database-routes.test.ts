const mockGetSession = jest.fn(async (): Promise<unknown> => ({ userId: 'u1', via: 'cookie' }));
jest.mock('@/lib/get-session', () => ({ getSession: () => mockGetSession() }));
const mockLimit = jest.fn((): unknown => null);
jest.mock('@/lib/rate-limit', () => ({ checkDatabaseMutationRateLimit: () => mockLimit() }));
jest.mock('@/repositories/user.repository', () => ({ userRepository: {} }));
jest.mock('@/lib/redis-lock', () => ({ withRedisLock: (_key: string, _ttl: number, fn: () => Promise<unknown>) => fn() }));
const mockRequest = jest.fn();
let mockConfigured = true;
const mockUser = { id: 'u1', email: 'me@x.co', dbHandle: 'vis' as string | null };
// The real service over a fake PocketBase and user store, so routes are checked end to end.
jest.mock('@/services/database', () => {
  const { DatabaseService } = jest.requireActual('@/services/database/database.service');
  const users = {
    findById: async () => mockUser,
    claimDbHandle: async (_id: string, handle: string) => {
      if (mockUser.dbHandle) return false;
      mockUser.dbHandle = handle;
      return true;
    },
    releaseDbHandle: async () => { mockUser.dbHandle = null; },
  };
  const settings = { url: 'http://pb.test', publicUrl: 'https://db.entrify.site', email: 'a@b.co', password: 'pw', allowedEmails: null };
  return {
    databaseService: new DatabaseService(users, { request: (...a: unknown[]) => mockRequest(...a) }, () => (mockConfigured ? settings : null)),
  };
});

import { NextRequest } from 'next/server';
import { UnauthorizedError } from '@/lib/errors';
import { GET as getStatus, POST as enable } from '@/app/api/database/route';
import { POST as createCollection } from '@/app/api/database/collections/route';
import { GET as listRecords } from '@/app/api/database/collections/[name]/records/route';

const req = (path: string, body?: unknown) =>
  new NextRequest(`http://localhost:3001${path}`, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
const params = (name: string) => ({ params: Promise.resolve({ name }) });

beforeEach(() => {
  mockConfigured = true;
  mockUser.dbHandle = 'vis';
  mockGetSession.mockResolvedValue({ userId: 'u1', via: 'cookie' });
  mockRequest.mockReset();
  mockRequest.mockImplementation(async (method: string, path: string, body?: object) => {
    if (method === 'GET' && path.startsWith('/api/collections?')) {
      return { items: [{ id: 'usr', name: 'vis_users', fields: [] }, { id: 'nts', name: 'vis_notes', fields: [] }], totalItems: 2 };
    }
    if (method === 'GET') return { items: [{ id: 'r1' }], totalItems: 1 };
    return { id: 'new', ...body };
  });
});

describe('database routes', () => {
  it('answers 401 without a session', async () => {
    mockGetSession.mockRejectedValue(new UnauthorizedError('Not authenticated'));
    expect((await getStatus(req('/api/database'))).status).toBe(401);
    expect((await enable(req('/api/database', { handle: 'vis' }))).status).toBe(401);
    expect((await createCollection(req('/api/database/collections', {}))).status).toBe(401);
    expect((await listRecords(req('/api/database/collections/notes/records'), params('notes'))).status).toBe(401);
  });

  it('reports available:false and refuses mutations with 503 when unconfigured', async () => {
    mockConfigured = false;
    mockUser.dbHandle = null;
    expect((await (await getStatus(req('/api/database'))).json()).data).toEqual({
      available: false, enabled: false, handle: null, url: null, collectionLimit: 10,
    });
    const res = await enable(req('/api/database', { handle: 'vis' }));
    expect(res.status).toBe(503);
    expect((await res.json()).error.message).toBe('Databases are not set up on this server');
    expect((await createCollection(req('/api/database/collections', { name: 'notes', preset: 'owner', fields: [] }))).status).toBe(503);
    expect((await listRecords(req('/api/database/collections/notes/records'), params('notes'))).status).toBe(503);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('enables with a handle, then 409s a second time', async () => {
    mockUser.dbHandle = null;
    const res = await enable(req('/api/database', { handle: 'Vis' }));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ enabled: true, handle: 'vis', url: 'https://db.entrify.site' });
    expect(mockRequest).toHaveBeenCalledWith('POST', '/api/collections', expect.objectContaining({ name: 'vis_users' }));
    expect((await enable(req('/api/database', { handle: 'other' }))).status).toBe(409);
  });

  it('refuses a bad handle and stops at the rate limit', async () => {
    mockUser.dbHandle = null;
    expect((await enable(req('/api/database', { handle: 'vis_x' }))).status).toBe(400);
    const { NextResponse } = await import('next/server');
    mockLimit.mockReturnValueOnce(NextResponse.json({ success: false }, { status: 429 }));
    expect((await enable(req('/api/database', { handle: 'vis' }))).status).toBe(429);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('creates a collection with preset rules', async () => {
    const res = await createCollection(req('/api/database/collections', {
      name: 'posts', preset: 'public-read', fields: [{ name: 'title', type: 'text', required: true }],
    }));
    expect(res.status).toBe(201);
    expect((await res.json()).data).toEqual({
      name: 'posts', fullName: 'vis_posts', preset: 'public-read', fields: [{ name: 'title', type: 'text', required: true }],
    });
  });

  it('rejects a custom preset and relations outside the tenant', async () => {
    expect((await createCollection(req('/api/database/collections', { name: 'posts', preset: 'custom', fields: [] }))).status).toBe(400);
    const res = await createCollection(req('/api/database/collections', {
      name: 'posts', preset: 'app-users', fields: [{ name: 'x', type: 'relation', target: 'secrets' }],
    }));
    expect(res.status).toBe(403);
  });

  it('lists records as a Page and 404s collections the user does not own', async () => {
    const res = await listRecords(req('/api/database/collections/notes/records?page=1&pageSize=10'), params('notes'));
    expect((await res.json()).data).toEqual({ items: [{ id: 'r1' }], total: 1, page: 1, pageSize: 10, pageCount: 1 });
    expect(mockRequest).toHaveBeenCalledWith('GET', '/api/collections/vis_notes/records?page=1&perPage=10&sort=-created');
    expect((await listRecords(req('/api/database/collections/other/records'), params('other'))).status).toBe(404);
  });
});
