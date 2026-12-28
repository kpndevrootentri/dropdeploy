const mockReadRepo = jest.fn();
jest.mock('@/lib/get-session', () => ({ getSession: async () => ({ userId: 'u1', via: 'jwt' }) }));
jest.mock('@/services/git-provider', () => ({
  gitProviderService: { readRepo: (...args: unknown[]) => mockReadRepo(...args) },
}));

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/git-providers/branches/route';
import { fetchGitHubBranches } from '@/lib/providers/github';
import { fetchGitLabBranches } from '@/lib/providers/gitlab';
import { GitReconnectRequiredError } from '@/lib/errors';
import { MAX_BRANCH_PAGES } from '@/lib/providers/branches';

const realFetch = global.fetch;
afterAll(() => { global.fetch = realFetch; });

const reply = (body: unknown, status = 200) => ({ ok: status < 300, status, json: async () => body, text: async () => '' });

function serve(answer: (url: string) => ReturnType<typeof reply>): jest.Mock {
  const mock = jest.fn(async (url: string) => answer(url));
  global.fetch = mock as unknown as typeof fetch;
  return mock;
}

describe('branch lookup', () => {
  const page1 = Array.from({ length: 100 }, (_, i) => ({ name: `b${i}` }));

  it('reads every page and puts the default branch first', async () => {
    const mock = serve((url) => reply(url.endsWith('&page=1') ? page1 : url.endsWith('&page=2') ? [{ name: 'master' }] : { default_branch: 'master' }));
    const { defaultBranch, branches } = await fetchGitHubBranches(undefined, 'acme/site');
    expect(defaultBranch).toBe('master');
    expect(branches).toHaveLength(101);
    expect(branches[0]).toBe('master');
    expect(mock).toHaveBeenCalledTimes(3);
  });

  it('asks GitLab for the whole subgroup path, and asks to reconnect on a refused token', async () => {
    const mock = serve(() => reply({}, 401));
    await expect(fetchGitLabBranches('glpat-fake', 'group/sub/app')).rejects.toBeInstanceOf(GitReconnectRequiredError);
    expect(mock.mock.calls[0][0]).toContain('/projects/group%2Fsub%2Fapp');
  });

  it('refuses other hosts without reading a token or calling out', async () => {
    const mock = serve(() => reply({}));
    const res = await POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ repoUrl: 'https://evil.test/a/b' }) }));
    expect(res.status).toBe(400);
    expect(mock).not.toHaveBeenCalled();
    expect(mockReadRepo).not.toHaveBeenCalled();
  });

  it('stops after the page cap', async () => {
    const page = (url: string) => Array.from({ length: 100 }, (_, i) => ({ name: `${url.slice(-1)}-${i}` }));
    const mock = serve((url) => reply(url.includes('/branches') ? page(url) : { default_branch: '1-0' }));
    const { branches } = await fetchGitHubBranches(undefined, 'acme/site');
    expect(branches).toHaveLength(MAX_BRANCH_PAGES * 100);
    expect(mock).toHaveBeenCalledTimes(1 + MAX_BRANCH_PAGES);
  });

  it('gives an empty GitHub repo no branches', async () => {
    serve((url) => reply(url.includes('/branches') ? [] : { default_branch: 'main' }));
    await expect(fetchGitHubBranches(undefined, 'acme/site')).resolves.toEqual({ defaultBranch: 'main', branches: [] });
  });

  it.each([[403, 429], [429, 429], [503, 502], [404, 404]])('answers a provider %i with %i', async (status, expected) => {
    serve(() => reply({}, status));
    await expect(fetchGitHubBranches('gho_fake', 'acme/site')).rejects.toMatchObject({ statusCode: expected });
  });

  it('answers a timeout or dropped connection with 502', async () => {
    global.fetch = jest.fn(async () => { throw new Error('timeout'); }) as unknown as typeof fetch;
    await expect(fetchGitLabBranches(undefined, 'group/app')).rejects.toMatchObject({ statusCode: 502 });
  });
});
