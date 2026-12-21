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
    expect(sql).toContain('AND (status IS NULL OR status NOT IN ($3,$4,$5))');
    expect(values).toEqual(['2026-11-20', 'p1', 499, 502, 504]);
  });

  it('counts every project when no id is given', async () => {
    await proxyHitRepository.countByDay('2026-11-20');
    const { text: sql, values } = sent();
    expect(sql).not.toContain('project_id');
    expect(values).toEqual(['2026-11-20', 499, 502, 504]);
  });

  it('still filters by project for an empty id rather than counting every project', async () => {
    await proxyHitRepository.countByDay('2026-11-20', '');
    const { text: sql, values } = sent();
    expect(sql).toContain('AND project_id = $2');
    expect(values).toEqual(['2026-11-20', '', 499, 502, 504]);
  });
});

describe('ProxyHitRepository.topReferrers', () => {
  it('groups hits by referrer host only, leaving out each site\'s own subdomain and custom domains', async () => {
    await proxyHitRepository.topReferrers('2026-11-20', 'app.test');
    const { text: sql, values } = sent();
    expect(sql).toContain("NULLIF(CASE WHEN referer ~* '^[a-z0-9.-]+$' THEN lower(referer)");
    expect(sql).toContain("WHEN referer LIKE '%/%' THEN lower(split_part(split_part(referer, '/', 3), ':', 1)) END, '') AS host");
    // Legacy non-URL, non-host values (e.g. 'not a url') match no branch and fall to NULL.
    expect(sql).not.toContain('ELSE referer');
    expect(sql).toContain("r.host <> p.slug || '.' || $5");
    expect(sql).toContain('c.hostname = r.host');
    expect(sql).toContain('LIMIT 10');
    expect(sql).toContain("created_at >= $1::timestamp AND (type = 'view' AND (status IS NULL OR status NOT IN ($2,$3,$4)))");
    expect(values).toEqual(['2026-11-20', 499, 502, 504, 'app.test']);
  });
});

describe('ProxyHitRepository.topPages', () => {
  it('groups hits by site and path from the given day', async () => {
    await proxyHitRepository.topPages('2026-11-20');
    const { text: sql, values } = sent();
    expect(sql).toContain('GROUP BY p.id, h.path ORDER BY count DESC LIMIT 10');
    expect(sql).toContain('(h.status IS NULL OR h.status NOT IN ($2,$3,$4))');
    expect(values).toEqual(['2026-11-20', 499, 502, 504]);
  });
});

describe('ProxyHitRepository.siteHealth', () => {
  it('counts 5xx and the p95 wait over rows with a status only, for all sites and the 10 worst', async () => {
    mockQueryRaw
      .mockResolvedValueOnce([{ views: 9, errors: 1, p95Ms: 120 }])
      .mockResolvedValueOnce([{ id: 'p1', name: 'Shop', email: 'a@b.test', views: 9, errors: 1, p95Ms: 120 }]);
    await expect(proxyHitRepository.siteHealth('2026-11-20')).resolves.toEqual({
      overall: { views: 9, errors: 1, p95Ms: 120 },
      sites: [{ id: 'p1', name: 'Shop', email: 'a@b.test', views: 9, errors: 1, p95Ms: 120 }],
    });
    const [overall, sites] = mockQueryRaw.mock.calls.map((call) => Prisma.sql(...call));
    for (const { text, values } of [overall, sites]) {
      expect(text).toContain('status IS NOT NULL');
      expect(text).toContain('>= 500');
      expect(values).toEqual(['2026-11-20']);
    }
    expect(sites.text).toContain('ORDER BY errors DESC, "p95Ms" DESC NULLS LAST LIMIT 10');
  });

  it('answers zero page loads when the range has none', async () => {
    mockQueryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    await expect(proxyHitRepository.siteHealth('2026-11-20')).resolves.toEqual({
      overall: { views: 0, errors: 0, p95Ms: null }, sites: [],
    });
  });
});

describe('ProxyHitRepository one-site visitor queries', () => {
  it('keep to one project and count human page views only', async () => {
    await proxyHitRepository.siteSummary('p1', '2026-11-20', '2026-11-27T10:00:00.000Z');
    await proxyHitRepository.siteBreakdowns('p1', '2026-11-20');
    for (const { text, values } of mockQueryRaw.mock.calls.map((call) => Prisma.sql(...call))) {
      expect(text).toContain('project_id = $1 AND created_at >= $2::timestamp');
      expect(text).toContain("type = 'view' AND device IS DISTINCT FROM 'bot'");
      expect(text).toContain('(status IS NULL OR status NOT IN (');
      expect(values.slice(0, 2)).toEqual(['p1', '2026-11-20']);
    }
    expect(Prisma.sql(...mockQueryRaw.mock.calls[0]).text).toContain('AND created_at < $3::timestamp');
  });

  it('counts every view of one site for its health, bots and failed loads included', async () => {
    await proxyHitRepository.siteHealthOf('p1', '2026-11-20');
    const { text, values } = sent();
    expect(text).toContain("project_id = $1 AND created_at >= $2::timestamp");
    expect(text).toContain("status IS NOT NULL AND type = 'view'");
    expect(text).not.toContain('bot');
    expect(values).toEqual(['p1', '2026-11-20']);
  });
});

describe('ProxyHitRepository platform-wide visitor queries', () => {
  it('counts visitors, sessions, views and bots per day in one pass, bots left out of visitors and sessions', async () => {
    await proxyHitRepository.visitorsByDay('2026-11-20');
    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    const { text: sql, values } = sent();
    expect(sql).toContain("COUNT(DISTINCT visitor_hash) FILTER (WHERE device IS DISTINCT FROM 'bot')");
    expect(sql).toContain("COUNT(DISTINCT session_id) FILTER (WHERE device IS DISTINCT FROM 'bot')");
    expect(sql).toContain("COUNT(*)::int AS views, COUNT(*) FILTER (WHERE device = 'bot')::int AS bots");
    expect(sql).toContain("created_at >= $1::timestamp AND type = 'view'");
    expect(values).toEqual(['2026-11-20', 499, 502, 504]);
  });

  it('ranks sites by bot page views, qualifying every column of the join', async () => {
    await proxyHitRepository.topBotSites('2026-11-20');
    const { text: sql, values } = sent();
    expect(sql).toContain("h.created_at >= $1::timestamp AND h.type = 'view'");
    expect(sql).toContain('(h.status IS NULL OR h.status NOT IN ($2,$3,$4))');
    expect(sql).toContain("AND h.device = 'bot'");
    expect(sql).toContain('LIMIT 10');
    expect(values).toEqual(['2026-11-20', 499, 502, 504]);
  });

  it('counts countries (top 15) and channels from human page views only', async () => {
    await proxyHitRepository.platformBreakdowns('2026-11-20');
    const { text: sql } = sent();
    expect(sql).toContain("type = 'view'");
    expect(sql).toContain("device IS DISTINCT FROM 'bot'");
    expect(sql).toContain('LIMIT 15');
    expect(sql).toContain("'channels'::text");
  });
});
