jest.mock('@/repositories/user.repository', () => ({ userRepository: {} }));
const mockWithRedisLock = jest.fn(async (_key: string, _ttl: number, fn: () => Promise<unknown>) => fn());
jest.mock('@/lib/redis-lock', () => ({ withRedisLock: (key: string, ttl: number, fn: () => Promise<unknown>) => mockWithRedisLock(key, ttl, fn) }));

import { DatabaseService } from '@/services/database/database.service';
import { canUseDatabase, PocketBaseClient, type IPocketBaseClient, type PocketBaseSettings } from '@/services/database/pocketbase-client';
import { presetRules, type PbCollection } from '@/services/database/payload';
import { ConflictError, QuotaExceededError, NotFoundError } from '@/lib/errors';

const settings: PocketBaseSettings = { url: 'http://pb.test', publicUrl: 'https://db.entrify.site', email: 'a@b.co', password: 'pw', allowedEmails: null };

const coll = (name: string, fields: PbCollection['fields'] = [], id = name): PbCollection =>
  ({ id, name, type: 'base', ...presetRules('vis', 'app-users'), fields });

function setup({ handle = 'vis' as string | null, collections = [] as PbCollection[], configured = true } = {}) {
  const users = {
    findById: jest.fn(async () => ({ id: 'u1', email: 'Me@x.co', dbHandle: handle })),
    claimDbHandle: jest.fn(async () => true),
    releaseDbHandle: jest.fn(async () => undefined),
  };
  const request = jest.fn(async (method: string, path: string, body?: unknown): Promise<unknown> => {
    if (method === 'GET' && path.startsWith('/api/collections?')) return { items: collections, totalItems: collections.length };
    if (method === 'GET') return { items: [{ id: 'r1', email: 'e@x.co', verified: true, created: 'now', password: 'x' }], totalItems: 26 };
    if (method === 'POST') return { id: 'new', fields: [], ...(body as object) };
    return undefined;
  });
  const client = { request } as unknown as IPocketBaseClient;
  const service = new DatabaseService(users as never, client, () => (configured ? settings : null));
  return { service, users, request };
}

describe('DatabaseService', () => {
  it('lets only allowlisted emails in when an allowlist is set', async () => {
    expect(canUseDatabase(settings, 'any@x.co')).toBe(true);
    expect(canUseDatabase(null, 'any@x.co')).toBe(false);
    const only = { ...settings, allowedEmails: ['me@x.co'] };
    expect(canUseDatabase(only, 'ME@x.co')).toBe(true);
    expect(canUseDatabase(only, 'other@x.co')).toBe(false);
    const users = { findById: jest.fn(async () => ({ id: 'u1', email: 'other@x.co', dbHandle: 'vis' })) };
    const blocked = new DatabaseService(users as never, { request: jest.fn() } as never, () => only);
    expect((await blocked.getStatus('u1')).available).toBe(false);
    await expect(blocked.enable('u1', 'vis')).rejects.toThrow('not set up');
    await expect(blocked.listCollections('u1')).rejects.toThrow('not set up');
  });

  it('reports the status, with the public url only when configured', async () => {
    expect(await setup().service.getStatus('u1')).toEqual({
      available: true, enabled: true, handle: 'vis', url: 'https://db.entrify.site', collectionLimit: 10,
    });
    expect(await setup({ configured: false, handle: null }).service.getStatus('u1')).toMatchObject({ available: false, enabled: false, url: null });
  });

  it('enables by claiming the handle, then creating <handle>_users', async () => {
    const { service, users, request } = setup({ handle: null });
    await service.enable('u1', 'vis');
    expect(users.claimDbHandle).toHaveBeenCalledWith('u1', 'vis');
    expect(request).toHaveBeenCalledWith('POST', '/api/collections', expect.objectContaining({ name: 'vis_users', type: 'auth' }));
  });

  it('releases the handle when PocketBase fails, and refuses a second enable', async () => {
    const { service, users, request } = setup({ handle: null });
    request.mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce(new Error('not found'));
    await expect(service.enable('u1', 'vis')).rejects.toThrow('down');
    expect(users.releaseDbHandle).toHaveBeenCalledWith('u1');
    users.claimDbHandle.mockResolvedValueOnce(false);
    await expect(service.enable('u1', 'vis')).rejects.toThrow(ConflictError);
  });

  it('keeps the handle when the create succeeded but its response was lost', async () => {
    const { service, users, request } = setup({ handle: null });
    request.mockRejectedValueOnce(new Error('timeout'));
    await service.enable('u1', 'vis');
    expect(request).toHaveBeenCalledWith('GET', '/api/collections/vis_users');
    expect(users.releaseDbHandle).not.toHaveBeenCalled();
  });

  it('refuses every action with 503 when PocketBase is not configured', async () => {
    const { service } = setup({ configured: false });
    await expect(service.enable('u1', 'vis')).rejects.toMatchObject({ statusCode: 503 });
    await expect(service.listCollections('u1')).rejects.toMatchObject({ statusCode: 503 });
  });

  it("lists only the user's own collections, never <handle>_users or look-alike prefixes", async () => {
    const { service } = setup({ collections: [coll('vis_users'), coll('vis_notes'), coll('vishnu_notes'), coll('vis2_x')] });
    expect((await service.listCollections('u1')).map((c) => c.fullName)).toEqual(['vis_notes']);
  });

  it('stops at 10 collections, not counting <handle>_users', async () => {
    const ten = Array.from({ length: 10 }, (_, i) => coll(`vis_c${i}`));
    await expect(setup({ collections: [coll('vis_users'), ...ten] }).service
      .createCollection('u1', { name: 'more', preset: 'public-cms', fields: [] })).rejects.toThrow(QuotaExceededError);
    const { service, request } = setup({ collections: [coll('vis_users'), ...ten.slice(1), coll('vishnu_x')] });
    await service.createCollection('u1', { name: 'more', preset: 'public-cms', fields: [] });
    expect(request).toHaveBeenCalledWith('POST', '/api/collections', expect.objectContaining({ name: 'vis_more' }));
  });

  it('counts and creates a collection under the per-user lock', async () => {
    const { service, request } = setup({ collections: [coll('vis_users')] });
    mockWithRedisLock.mockImplementationOnce(async (_key, _ttl, fn) => {
      expect(request).not.toHaveBeenCalledWith('POST', expect.anything(), expect.anything());
      const view = await fn();
      expect(request).toHaveBeenCalledWith('POST', '/api/collections', expect.objectContaining({ name: 'vis_more' }));
      return view;
    });
    await service.createCollection('u1', { name: 'more', preset: 'public-cms', fields: [] });
    expect(mockWithRedisLock).toHaveBeenCalledWith('db-collection:lock:u1', 30_000, expect.any(Function));

    mockWithRedisLock.mockRejectedValueOnce(new ConflictError('busy'));
    request.mockClear();
    await expect(service.createCollection('u1', { name: 'again', preset: 'public-cms', fields: [] })).rejects.toThrow(ConflictError);
    expect(request).not.toHaveBeenCalledWith('POST', expect.anything(), expect.anything());
  });

  it("will not touch another tenant's collection or the auth collection by short name", async () => {
    const { service, request } = setup({ collections: [coll('vis_users'), coll('vishnu_notes')] });
    await expect(service.deleteCollection('u1', 'hnu_notes')).rejects.toThrow(NotFoundError);
    await expect(service.listRecords('u1', 'users', { page: 1, pageSize: 25 })).rejects.toThrow(NotFoundError);
    await expect(service.deleteRecord('u1', '../vishnu_notes', 'abcdefghijklmno')).rejects.toThrow(NotFoundError);
    expect(request).not.toHaveBeenCalledWith('DELETE', expect.anything());
  });

  it('pages records newest first and app users without private fields', async () => {
    const { service, request } = setup({ collections: [coll('vis_notes')] });
    expect(await service.listRecords('u1', 'notes', { page: 2, pageSize: 25 })).toMatchObject({ total: 26, page: 2, pageCount: 2 });
    expect(request).toHaveBeenCalledWith('GET', '/api/collections/vis_notes/records?page=2&perPage=25&sort=-created');
    const users = await service.listAppUsers('u1', { page: 1, pageSize: 25 });
    expect(users.items).toEqual([{ id: 'r1', email: 'e@x.co', verified: true, created: 'now' }]);
  });

  it('refuses a malformed record id before calling PocketBase', async () => {
    const { service, request } = setup();
    await expect(service.deleteAppUser('u1', '../../x')).rejects.toThrow(NotFoundError);
    expect(request).not.toHaveBeenCalled();
  });

  it('deletes all collections, linked-to ones last, and is a no-op when off or never enabled', async () => {
    const { service, request } = setup({
      collections: [
        coll('vis_users', [], 'usr'),
        coll('vis_posts', [{ name: 'owner', type: 'relation', collectionId: 'usr' }], 'pst'),
        coll('vis_comments', [{ name: 'post', type: 'relation', collectionId: 'pst' }], 'cmt'),
        coll('vishnu_x'),
      ],
    });
    await service.deleteAllForUser('u1');
    const deleted = request.mock.calls.filter(([m]) => m === 'DELETE').map(([, p]) => p);
    expect(deleted).toEqual(['/api/collections/vis_comments', '/api/collections/vis_posts', '/api/collections/vis_users']);

    for (const s of [setup({ configured: false }), setup({ handle: null })]) {
      await s.service.deleteAllForUser('u1');
      expect(s.request).not.toHaveBeenCalled();
    }
  });
});

describe('PocketBaseClient', () => {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  it('logs in once, reuses the token and logs in again once on a 401', async () => {
    const fetchImpl = jest.fn()
      .mockResolvedValueOnce(json(200, { token: 't1' }))
      .mockResolvedValueOnce(json(200, { ok: 1 }))
      .mockResolvedValueOnce(json(401, {}))
      .mockResolvedValueOnce(json(200, { token: 't2' }))
      .mockResolvedValueOnce(json(200, { ok: 2 }));
    const client = new PocketBaseClient(() => settings, fetchImpl as unknown as typeof fetch);
    expect(await client.request('GET', '/api/x')).toEqual({ ok: 1 });
    expect(await client.request('GET', '/api/x')).toEqual({ ok: 2 });
    expect(fetchImpl.mock.calls.map(([url, init]) => [url, init.headers.Authorization])).toEqual([
      ['http://pb.test/api/collections/_superusers/auth-with-password', undefined],
      ['http://pb.test/api/x', 't1'],
      ['http://pb.test/api/x', 't1'],
      ['http://pb.test/api/collections/_superusers/auth-with-password', undefined],
      ['http://pb.test/api/x', 't2'],
    ]);
  });

  it("maps errors without PocketBase's own messages", async () => {
    const fetchImpl = jest.fn()
      .mockResolvedValueOnce(json(200, { token: 't' }))
      .mockResolvedValueOnce(json(400, { message: 'internal detail', data: { name: { message: 'secret' } } }))
      .mockResolvedValueOnce(json(500, { message: 'boom' }))
      .mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const client = new PocketBaseClient(() => settings, fetchImpl as unknown as typeof fetch);
    const err400 = await client.request('POST', '/api/x', {}).catch((e: Error) => e);
    expect(err400).toMatchObject({ statusCode: 400, message: 'The database refused this change (check: name)' });
    await expect(client.request('GET', '/api/x')).rejects.toMatchObject({ statusCode: 502, code: 'DATABASE_UNAVAILABLE' });
    await expect(client.request('GET', '/api/x')).rejects.toMatchObject({ statusCode: 502 });
  });

  it('answers 503 when not configured', async () => {
    await expect(new PocketBaseClient(() => null, jest.fn()).request('GET', '/x')).rejects.toMatchObject({ statusCode: 503 });
  });
});
