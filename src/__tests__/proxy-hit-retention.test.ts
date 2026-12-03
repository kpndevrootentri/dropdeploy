type Hit = { id: string; createdAt: Date };

/** Just enough of the proxy_hits table for deleteOlderThan: an age filter with a row limit, and delete by id. */
let mockHits: Hit[] = [];
const mockFindMany = jest.fn(async ({ where, take }: { where: { createdAt: { lt: Date } }; take: number }) =>
  mockHits.filter((h) => h.createdAt < where.createdAt.lt).slice(0, take).map(({ id }) => ({ id })));
const mockDeleteMany = jest.fn(async ({ where }: { where: { id: { in: string[] } } }) => {
  const before = mockHits.length;
  mockHits = mockHits.filter((h) => !where.id.in.includes(h.id));
  return { count: before - mockHits.length };
});
jest.mock('@/lib/prisma', () => ({
  prisma: {
    proxyHit: {
      findMany: (args: never) => mockFindMany(args),
      deleteMany: (args: never) => mockDeleteMany(args),
    },
  },
}));

import { PROXY_HIT_DELETE_BATCH, ProxyHitRepository } from '@/repositories/proxy-hit.repository';

const cutoff = new Date('2026-09-01T00:00:00Z');
const old = new Date('2026-08-01T00:00:00Z');
const recent = new Date('2026-11-01T00:00:00Z');
const hits = (n: number, createdAt: Date, prefix: string): Hit[] =>
  Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, createdAt }));

beforeEach(() => {
  mockHits = [];
  mockFindMany.mockClear();
  mockDeleteMany.mockClear();
});

describe('ProxyHitRepository.deleteOlderThan', () => {
  const repo = new ProxyHitRepository();

  it('deletes in batches until no old rows remain, keeping newer ones, and returns the total', async () => {
    mockHits = [...hits(2 * PROXY_HIT_DELETE_BATCH + 3, old, 'old-'), ...hits(5, recent, 'new-')];
    await expect(repo.deleteOlderThan(cutoff)).resolves.toBe(2 * PROXY_HIT_DELETE_BATCH + 3);
    expect(mockDeleteMany.mock.calls.map(([{ where }]) => where.id.in.length)).toEqual([PROXY_HIT_DELETE_BATCH, PROXY_HIT_DELETE_BATCH, 3]);
    expect(mockFindMany).toHaveBeenCalledTimes(3);
    expect(mockFindMany).toHaveBeenCalledWith({ where: { createdAt: { lt: cutoff } }, orderBy: { createdAt: 'asc' }, select: { id: true }, take: PROXY_HIT_DELETE_BATCH });
    expect(mockHits.map((h) => h.id)).toEqual(['new-0', 'new-1', 'new-2', 'new-3', 'new-4']);
  });

  it('checks once more after a full last batch, then stops', async () => {
    mockHits = hits(PROXY_HIT_DELETE_BATCH, old, 'old-');
    await expect(repo.deleteOlderThan(cutoff)).resolves.toBe(PROXY_HIT_DELETE_BATCH);
    expect(mockFindMany).toHaveBeenCalledTimes(2);
    expect(mockDeleteMany).toHaveBeenCalledTimes(1);
  });

  it('runs no delete on an empty table', async () => {
    await expect(repo.deleteOlderThan(cutoff)).resolves.toBe(0);
    expect(mockFindMany).toHaveBeenCalledTimes(1);
    expect(mockDeleteMany).not.toHaveBeenCalled();
  });

  it('counts only the rows it really deleted when another run removed some first', async () => {
    mockHits = hits(3, old, 'old-');
    mockDeleteMany.mockImplementationOnce(async ({ where }) => {
      mockHits = mockHits.filter((h) => !where.id.in.includes(h.id));
      return { count: 1 };
    });
    await expect(repo.deleteOlderThan(cutoff)).resolves.toBe(1);
  });
});
