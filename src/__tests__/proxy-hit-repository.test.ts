import { Prisma } from '@prisma/client';

const mockQueryRaw = jest.fn<Promise<unknown[]>, [TemplateStringsArray, ...unknown[]]>(async () => [{ date: '2026-12-01', count: 3 }]);
jest.mock('@/lib/prisma', () => ({ prisma: { $queryRaw: (...args: [TemplateStringsArray, ...unknown[]]) => mockQueryRaw(...args) } }));

import { proxyHitRepository } from '@/repositories/proxy-hit.repository';

/** The statement as Postgres receives it: SQL text with $n placeholders and the bound values. */
const sent = (): Prisma.Sql => Prisma.sql(...mockQueryRaw.mock.calls[0]);

beforeEach(() => mockQueryRaw.mockClear());

describe('ProxyHitRepository.countByDay', () => {
  it('groups one project\'s hits by UTC day in SQL, binding the day and the project id', async () => {
    await expect(proxyHitRepository.countByDay('2026-11-20', 'p1')).resolves.toEqual([{ date: '2026-12-01', count: 3 }]);
    const { text: sql, values } = sent();
    expect(sql).toContain("to_char(created_at, 'YYYY-MM-DD') AS date, COUNT(*)::int AS count");
    expect(sql).toContain('WHERE created_at >= $1::timestamp');
    expect(sql).toContain('AND project_id = $2');
    expect(sql).toContain('GROUP BY 1');
    expect(values).toEqual(['2026-11-20', 'p1']);
  });

  it('counts every project when no id is given', async () => {
    await proxyHitRepository.countByDay('2026-11-20');
    const { text: sql, values } = sent();
    expect(sql).not.toContain('project_id');
    expect(values).toEqual(['2026-11-20']);
  });

  it('still filters by project for an empty id rather than counting every project', async () => {
    await proxyHitRepository.countByDay('2026-11-20', '');
    const { text: sql, values } = sent();
    expect(sql).toContain('AND project_id = $2');
    expect(values).toEqual(['2026-11-20', '']);
  });
});
