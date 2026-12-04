const mockGetToken = jest.fn<Promise<string | null>, [string, string]>();
jest.mock('@/lib/get-session', () => ({ getSession: async () => ({ userId: 'u1', via: 'jwt' }) }));
jest.mock('@/services/git-provider', () => ({
  gitProviderService: { getTokenOrReconnect: (userId: string, source: string) => mockGetToken(userId, source) },
}));

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/detect-type/route';
import { GitReconnectRequiredError } from '@/lib/errors';

const TOKEN = 'gho_fake_secret_token';
const realFetch = global.fetch;
let fetchMock: jest.Mock;

/** Answers each request with `reply(url, headers)`: a status and an optional body. */
function serve(reply: (url: string, headers: Record<string, string>) => { status: number; body?: string }): void {
  fetchMock = jest.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
    const { status, body = '' } = reply(url, init?.headers ?? {});
    return { ok: status >= 200 && status < 300, status, text: async () => body };
  });
  global.fetch = fetchMock as unknown as typeof fetch;
}

const detect = async (repoUrl: string) => {
  const res = await POST(new NextRequest('http://localhost/api/detect-type', { method: 'POST', body: JSON.stringify({ repoUrl }) }));
  return { status: res.status, body: await res.json() };
};

beforeEach(() => mockGetToken.mockReset());
afterAll(() => { global.fetch = realFetch; });

describe('POST /api/detect-type', () => {
  it('reads a public repo without a token when no provider is connected', async () => {
    mockGetToken.mockResolvedValue(null);
    serve((url) => (url.endsWith('/package.json') ? { status: 200, body: JSON.stringify({ dependencies: { react: '19' } }) } : { status: 404 }));

    const { status, body } = await detect('https://github.com/acme/site');
    expect(status).toBe(200);
    expect(body.data).toMatchObject({ type: 'REACT', confidence: 'high' });
    expect(fetchMock.mock.calls.every(([url, init]) => url.startsWith('https://raw.githubusercontent.com/') && !init.headers.Authorization)).toBe(true);
  });

  it('falls back to public access when the stored token cannot be read', async () => {
    mockGetToken.mockRejectedValue(new Error('Unsupported state or unable to authenticate data'));
    serve(() => ({ status: 404 }));
    expect((await detect('https://github.com/acme/site')).status).toBe(200);
  });

  it('answers GIT_RECONNECT_REQUIRED, without reading the repo, when GitLab rejected the token refresh', async () => {
    mockGetToken.mockRejectedValue(new GitReconnectRequiredError('GITLAB'));
    serve(() => ({ status: 404 }));
    const { status, body } = await detect('https://gitlab.com/group/private-app');
    expect(status).toBe(409);
    expect(body.error.code).toBe('GIT_RECONNECT_REQUIRED');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers GIT_RECONNECT_REQUIRED when GitHub refuses the stored token, without the token', async () => {
    mockGetToken.mockResolvedValue(TOKEN);
    serve((url, headers) => (url.startsWith('https://api.github.com/') && headers.Authorization === `Bearer ${TOKEN}` ? { status: 401, body: '{"message":"Bad credentials"}' } : { status: 500 }));

    const { status, body } = await detect('https://github.com/acme/private-site');
    expect(status).toBe(409);
    expect(body.error).toEqual({ code: 'GIT_RECONNECT_REQUIRED', message: 'Your GitHub connection has expired or was revoked. Reconnect GitHub to continue.' });
    expect(JSON.stringify(body)).not.toContain(TOKEN);
  });

  it('names GitLab when GitLab refuses its token', async () => {
    mockGetToken.mockResolvedValue('glpat-fake');
    serve(() => ({ status: 401 }));
    const { status, body } = await detect('https://gitlab.com/group/sub/app');
    expect(status).toBe(409);
    expect(body.error.message).toBe('Your GitLab connection has expired or was revoked. Reconnect GitLab to continue.');
    expect(mockGetToken).toHaveBeenCalledWith('u1', 'GITLAB');
  });

  it('only a 401 asks to reconnect: missing files and other errors with a token still detect', async () => {
    mockGetToken.mockResolvedValue(TOKEN);
    serve((url) => (url.includes('/index.html') ? { status: 200, body: '<html></html>' } : url.includes('/go.mod') ? { status: 403 } : { status: 404 }));
    const { status, body } = await detect('https://github.com/acme/site');
    expect(status).toBe(200);
    expect(body.data).toMatchObject({ type: 'STATIC', confidence: 'medium' });
  });

  it("picks the token by the URL's host, so one provider's token is never sent to the other", async () => {
    mockGetToken.mockResolvedValue(null);
    serve(() => ({ status: 404 }));
    await detect('https://github.com/acme/gitlab.com-notes');
    expect(mockGetToken).toHaveBeenCalledWith('u1', 'GITHUB');
  });
});
