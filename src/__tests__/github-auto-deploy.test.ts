// The Prisma client loads .env when it is imported; the service under test gets fakes instead.
jest.mock('@/lib/prisma', () => ({ prisma: {} }));

import { handleApiError } from '@/lib/api-error';
import { GitReconnectRequiredError } from '@/lib/errors';

// Set before the service loads: the config is read and cached on import.
process.env.APP_URL = 'https://app.test';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { WebhookService } = require('@/services/webhook/webhook.service') as typeof import('@/services/webhook/webhook.service');

const TOKEN = 'gho_fake_secret_token';
const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; });

function setup(hookStatus: number) {
  const project = { id: 'p1', userId: 'u1', source: 'GITHUB', githubUrl: 'https://github.com/acme/site.git', githubHookId: null };
  const projectRepo = {
    findById: jest.fn().mockResolvedValue(project),
    setWebhookConfig: jest.fn(async (_id: string, data: object) => ({ ...project, ...data, autoDeploy: true })),
  };
  const gitProvider = { getTokenForDeployment: jest.fn().mockResolvedValue(TOKEN) };
  const encryption = { encrypt: (v: string) => ({ encryptedValue: `enc:${v}`, iv: 'iv', authTag: 'tag' }), decrypt: jest.fn() };
  const fetchMock = jest.fn(async () => ({
    ok: hookStatus >= 200 && hookStatus < 300,
    status: hookStatus,
    json: async () => ({ id: 42 }),
    text: async () => '{"message":"Bad credentials"}',
  }));
  global.fetch = fetchMock as unknown as typeof fetch;
  return { service: new WebhookService(projectRepo as never, gitProvider as never, encryption as never), projectRepo, fetchMock };
}

describe('turning on auto-deploy for a GitHub project', () => {
  it('registers the push hook with the stored token', async () => {
    const { service, projectRepo, fetchMock } = setup(201);
    await service.enableAutoDeploy('p1', 'u1');
    expect(fetchMock).toHaveBeenCalledWith('https://api.github.com/repos/acme/site/hooks', expect.objectContaining({ method: 'POST' }));
    expect(projectRepo.setWebhookConfig).toHaveBeenCalledWith('p1', expect.objectContaining({ githubHookId: '42' }));
  });

  it('asks to reconnect GitHub, saying where, when GitHub refuses the token, and saves nothing', async () => {
    const { service, projectRepo } = setup(401);
    const err = await service.enableAutoDeploy('p1', 'u1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitReconnectRequiredError);
    expect(projectRepo.setWebhookConfig).not.toHaveBeenCalled();

    // What the PATCH answers; the settings toggle shows error.message.
    const res = handleApiError(err);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toEqual({
      code: 'GIT_RECONNECT_REQUIRED',
      message: 'Your GitHub connection has expired or was revoked. Reconnect GitHub in account Settings → Git Connections to continue.',
    });
    expect(JSON.stringify(body)).not.toContain(TOKEN);
  });

  it('keeps other refusals (no admin rights on the repo) a plain error', async () => {
    const { service } = setup(404);
    const err = await service.enableAutoDeploy('p1', 'u1').catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(GitReconnectRequiredError);
    expect((err as Error).message).toMatch(/hook creation failed \(404\)/);
  });
});
