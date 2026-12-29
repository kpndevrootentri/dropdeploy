/** Each quota count and insert runs inside one transaction that first takes a per-user advisory lock. */
const mockTx = {
  $executeRaw: jest.fn(async () => 1),
    customDomain: { count: jest.fn(async () => 0), create: jest.fn(async () => ({ id: 'd1' })) },
  apiToken: { count: jest.fn(async () => 0), create: jest.fn(async () => ({ id: 't1' })) },
};
const mockPrisma = {
  $transaction: jest.fn(async (fn: (tx: typeof mockTx) => unknown) => fn(mockTx)),
  customDomain: { count: jest.fn(), create: jest.fn() },
  apiToken: { count: jest.fn(), create: jest.fn() },
};
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma, ADVISORY_LOCK_SCOPE: { domainQuota: 1, apiTokenQuota: 2 } }));

import { DomainRepository } from '@/repositories/domain.repository';
import { ApiTokenRepository } from '@/repositories/api-token.repository';

const lockSql = (call: unknown[]) => (call[0] as string[]).join('?');

beforeEach(() => jest.clearAllMocks());

describe('per-user quota locks', () => {
  it('adds a domain only under the lock, and returns null at the quota', async () => {
    const repo = new DomainRepository();
    const data = { hostname: 'a.com', projectId: 'p1', verificationToken: 'x' };
    await expect(repo.create(data, 'u1', 1)).resolves.toEqual({ id: 'd1' });
    expect(lockSql(mockTx.$executeRaw.mock.calls[0])).toContain('pg_advisory_xact_lock(?::int4, hashtext(?))');
    expect(mockTx.$executeRaw.mock.calls[0].slice(1)).toEqual([1, 'u1']);
    expect(mockTx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(mockTx.customDomain.count.mock.invocationCallOrder[0]);
    expect(mockTx.customDomain.count).toHaveBeenCalledWith({ where: { project: { userId: 'u1' } } });
    expect(mockPrisma.customDomain.create).not.toHaveBeenCalled();

    mockTx.customDomain.count.mockResolvedValueOnce(1);
    mockTx.customDomain.create.mockClear();
    await expect(repo.create(data, 'u1', 1)).resolves.toBeNull();
    expect(mockTx.customDomain.create).not.toHaveBeenCalled();
  });

  it('creates an API token only under the lock, counting only live tokens', async () => {
    const repo = new ApiTokenRepository();
    const now = new Date();
    const data = { userId: 'u1', name: 'CI', tokenHash: 'h', prefix: 'ent_', scope: 'DEPLOY' as const, expiresAt: null };
    await expect(repo.create(data, 20, now)).resolves.toEqual({ id: 't1' });
    expect(mockTx.$executeRaw.mock.calls[0].slice(1)).toEqual([2, 'u1']);
    expect(mockTx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(mockTx.apiToken.count.mock.invocationCallOrder[0]);
    expect(mockTx.apiToken.count).toHaveBeenCalledWith({
      where: { userId: 'u1', revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    });

    mockTx.apiToken.count.mockResolvedValueOnce(20);
    mockTx.apiToken.create.mockClear();
    await expect(repo.create(data, 20, now)).resolves.toBeNull();
    expect(mockTx.apiToken.create).not.toHaveBeenCalled();
  });
});
