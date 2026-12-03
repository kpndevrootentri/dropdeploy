const mockListRepos = jest.fn();
const mockRedisGet = jest.fn();
const mockRedisSet = jest.fn();
const mockRedisDel = jest.fn();
jest.mock('@/lib/get-session', () => ({ getSession: async () => ({ userId: 'u1', via: 'jwt' }) }));
jest.mock('@/lib/redis', () => ({ getRedisConnection: () => ({ get: mockRedisGet, set: mockRedisSet, del: mockRedisDel }) }));
// A page size of 2 keeps the fixtures short.
jest.mock('@/services/git-provider', () => ({
  REPO_PAGE_SIZE: 2,
  gitProviderService: { listRepos: (...args: unknown[]) => mockListRepos(...args) },
}));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/git-providers/[provider]/repos/route';
import { GitReconnectRequiredError } from '@/lib/errors';

const repo = (id: string) => ({ id, name: id, fullName: `me/${id}` });
const get = (provider: string, query: string) =>
  GET(new NextRequest(`http://localhost:3001/api/git-providers/${provider}/repos?${query}`), { params: Promise.resolve({ provider }) });

beforeEach(() => {
  mockListRepos.mockReset();
  mockRedisGet.mockReset().mockResolvedValue(null);
  mockRedisSet.mockReset().mockResolvedValue('OK');
  mockRedisDel.mockReset().mockResolvedValue(1);
});

describe('GET /api/git-providers/:provider/repos', () => {
  it('returns GIT_RECONNECT_REQUIRED with its message when the token is refused', async () => {
    mockListRepos.mockRejectedValue(new GitReconnectRequiredError('GITLAB'));
    const res = await get('gitlab', 'q=&page=1');
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      success: false,
      error: { code: 'GIT_RECONNECT_REQUIRED', message: 'Your GitLab connection has expired or was revoked. Reconnect GitLab to continue.' },
    });
    expect(mockRedisSet).not.toHaveBeenCalled();
  });

  it('drops the cached unfiltered page 1 when the token is refused, so reopening the picker shows Reconnect', async () => {
    mockListRepos.mockRejectedValue(new GitReconnectRequiredError('GITLAB'));
    expect((await get('gitlab', 'q=web&page=2')).status).toBe(409);
    expect(mockRedisDel).toHaveBeenCalledWith('repos:u1:GITLAB:1:');
  });

  it('adds hasMore: true for a full page and false for a short one, keeping data as the list', async () => {
    mockListRepos.mockResolvedValueOnce([repo('a'), repo('b')]).mockResolvedValueOnce([repo('c')]);
    expect(await (await get('github', 'q=web&page=1')).json()).toEqual({ success: true, data: [repo('a'), repo('b')], hasMore: true });
    expect(await (await get('github', 'q=web&page=2')).json()).toEqual({ success: true, data: [repo('c')], hasMore: false });
    expect(mockListRepos).toHaveBeenLastCalledWith('u1', 'GITHUB', 'web', 2);
  });

  it('caches page 1 only, so Load more pages are always fresh', async () => {
    mockRedisGet.mockResolvedValue(JSON.stringify([repo('a'), repo('b')]));
    mockListRepos.mockResolvedValue([repo('c')]);
    expect(await (await get('github', 'q=&page=2')).json()).toEqual({ success: true, data: [repo('c')], hasMore: false });
    expect(mockRedisGet).not.toHaveBeenCalled();
    expect(mockRedisSet).not.toHaveBeenCalled();
  });

  it('adds hasMore to a cached page too', async () => {
    mockRedisGet.mockResolvedValue(JSON.stringify([repo('a'), repo('b')]));
    expect(await (await get('github', 'page=1')).json()).toEqual({ success: true, data: [repo('a'), repo('b')], hasMore: true, cached: true });
    expect(mockListRepos).not.toHaveBeenCalled();
  });
});
