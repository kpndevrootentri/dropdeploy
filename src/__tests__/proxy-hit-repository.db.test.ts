/**
 * Runs the site analytics SQL against a real Postgres. Skipped unless TEST_DATABASE_URL names a
 * throwaway database with the schema pushed (npx prisma db push); it deletes what it seeds.
 */
const url = process.env.TEST_DATABASE_URL;
const maybe = url ? describe : describe.skip;

maybe('proxy hit repository on Postgres', () => {
  type Repo = typeof import('@/repositories/proxy-hit.repository');
  let prisma: typeof import('@/lib/prisma').prisma;
  let repo: Repo['proxyHitRepository'];
  const userId = `dbtest-${Date.now()}`;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma } = await import('@/lib/prisma'));
    ({ proxyHitRepository: repo } = await import('@/repositories/proxy-hit.repository'));
    await prisma.user.create({ data: { id: userId, email: `${userId}@test.invalid`, passwordHash: 'x' } });
    for (const id of ['site', 'other']) {
      await prisma.project.create({ data: { id: `${userId}-${id}`, userId, name: id, slug: `${userId}-${id}`, source: 'UPLOAD', type: 'STATIC' } });
    }
    const hit = (at: string, path: string, extra: Record<string, unknown> = {}) => ({
      projectId: `${userId}-site`, path, createdAt: new Date(at), status: 200, device: 'desktop', browser: 'Chrome', ...extra,
    });
    await prisma.proxyHit.createMany({
      data: [
        // Day 1: visitor a reads two pages in one session, visitor b bounces from search.
        hit('2026-12-01T10:00:00Z', '/', { visitorHash: 'a', sessionId: 's1', channel: 'direct' }),
        hit('2026-12-01T10:05:00Z', '/about', { visitorHash: 'a', sessionId: 's1' }),
        hit('2026-12-01T11:00:00Z', '/blog', { visitorHash: 'b', sessionId: 's2', channel: 'search', referer: 'www.google.com' }),
        // Day 2: visitor a again (a new day's visitor), on a missing page.
        hit('2026-12-02T09:00:00Z', '/gone', { visitorHash: 'a', sessionId: 's3', channel: 'direct', status: 404 }),
        // Not visits: a bot, an unreachable app, another site.
        hit('2026-12-01T12:00:00Z', '/', { device: 'bot' }),
        hit('2026-12-02T12:00:00Z', '/', { visitorHash: 'c', sessionId: 's4', status: 502 }),
        hit('2026-12-01T10:00:00Z', '/', { projectId: `${userId}-other`, visitorHash: 'a', sessionId: 's5' }),
      ],
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.user.delete({ where: { id: userId } }).catch(() => {});
    await prisma.$disconnect();
  });

  it('sums views, daily visitors, sessions and bounces', async () => {
    expect(await repo.siteSummary(`${userId}-site`, '2026-12-01')).toEqual({ views: 4, visitors: 3, sessions: 3, sessionViews: 4, bounces: 2 });
    expect(await repo.siteSummary(`${userId}-site`, '2026-12-01', '2026-12-02')).toEqual({ views: 3, visitors: 2, sessions: 2, sessionViews: 3, bounces: 1 });
  });

  it('breaks views and sessions down', async () => {
    const rows = await repo.siteBreakdowns(`${userId}-site`, '2026-12-01');
    const list = (kind: string) => rows.filter((row) => row.kind === kind).map(({ key, count }) => [key, count]);
    expect(list('day')).toEqual(expect.arrayContaining([['2026-12-01', 3], ['2026-12-02', 1]]));
    expect(list('pages')).toEqual([['/', 1], ['/about', 1], ['/blog', 1], ['/gone', 1]]);
    expect(list('entryPages')).toEqual([['/', 1], ['/blog', 1], ['/gone', 1]]);
    expect(list('exitPages')).toEqual([['/about', 1], ['/blog', 1], ['/gone', 1]]);
    expect(list('channels')).toEqual([['direct', 2], ['search', 1]]);
    expect(list('referrers')).toEqual([['www.google.com', 1]]);
    expect(list('devices')).toEqual([['desktop', 4]]);
    expect(list('notFound')).toEqual([['/gone', 1]]);
  });
});
