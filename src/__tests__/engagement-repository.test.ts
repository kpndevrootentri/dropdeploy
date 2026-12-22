import { Prisma } from '@prisma/client';

const mockQueryRaw = jest.fn<Promise<unknown[]>, [TemplateStringsArray, ...unknown[]]>(async () => [{}]);
jest.mock('@/lib/prisma', () => ({ prisma: { $queryRaw: (...args: [TemplateStringsArray, ...unknown[]]) => mockQueryRaw(...args) } }));

import { engagementRepository } from '@/repositories/engagement.repository';

/** The statement as Postgres receives it. */
const sent = (): Prisma.Sql => Prisma.sql(...mockQueryRaw.mock.calls[0]);

beforeEach(() => mockQueryRaw.mockClear());

it('summary counts only sessions with a view, and averages each page-session\'s deepest scroll', async () => {
  await engagementRepository.summary('p1', '2026-12-01');
  const { text } = sent();
  expect(text).toContain("HAVING COUNT(*) FILTER (WHERE type = 'view') > 0");
  expect(text).toContain("SELECT MAX(scroll_pct) AS depth FROM h WHERE type = 'engagement' GROUP BY session_id, path");
  expect(text).toContain('(SELECT AVG(depth) FROM d)');
  expect(text).toContain('(SELECT COALESCE(SUM(views), 0) FROM s WHERE engagements > 0)::int AS "engagedViews"');
});

it('goals compare paths without a trailing slash, .html or index.html', async () => {
  await engagementRepository.goals('p1', '2026-12-01', ['/thanks/']);
  const { text, values } = sent();
  expect(text).toContain("regexp_replace(h.path, '(/index)?(\\.html?)?/*$', '') = regexp_replace(g.goal, '(/index)?(\\.html?)?/*$', '')");
  expect(values).toContainEqual(['/thanks/']);
});
