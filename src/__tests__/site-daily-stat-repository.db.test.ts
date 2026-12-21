/**
 * Runs the daily totals SQL against a real Postgres. Skipped unless TEST_DATABASE_URL names a
 * throwaway database with the schema pushed (npx prisma db push); it deletes what it seeds.
 */
export {};

const url = process.env.TEST_DATABASE_URL;
const maybe = url ? describe : describe.skip;

maybe('site daily stat repository on Postgres', () => {
  type Repo = typeof import('@/repositories/site-daily-stat.repository');
  let prisma: typeof import('@/lib/prisma').prisma;
  let repo: Repo['siteDailyStatRepository'];
  const userId = `dbtest-daily-${Date.now()}`;
  const site = `${userId}-site`;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma } = await import('@/lib/prisma'));
    ({ siteDailyStatRepository: repo } = await import('@/repositories/site-daily-stat.repository'));
    await prisma.user.create({ data: { id: userId, email: `${userId}@test.invalid`, passwordHash: 'x' } });
    for (const id of ['site', 'old', 'new']) {
      await prisma.project.create({ data: { id: `${userId}-${id}`, userId, name: id, slug: `${userId}-${id}`, source: 'UPLOAD', type: 'STATIC' } });
    }
    const hit = (at: string, extra: Record<string, unknown> = {}) => ({
      projectId: site, path: '/', createdAt: new Date(at), status: 200, device: 'desktop', ...extra,
    });
    // Dates no other test seeds, since the rollup covers every site.
    await prisma.proxyHit.createMany({
      data: [
        // Visitor a's session runs past UTC midnight: it counts on both days.
        hit('2025-03-01T23:50:00Z', { visitorHash: 'a', sessionId: 's1' }),
        hit('2025-03-02T00:10:00Z', { visitorHash: 'a', sessionId: 's1' }),
        hit('2025-03-01T10:00:00Z', { visitorHash: 'b', sessionId: 's2' }),
        hit('2025-03-01T10:05:00Z', { visitorHash: 'b', sessionId: 's2' }),
        // Not visits: a bot and an unreachable app.
        hit('2025-03-01T12:00:00Z', { device: 'bot', visitorHash: 'c', sessionId: 's3' }),
        hit('2025-03-02T12:00:00Z', { visitorHash: 'd', sessionId: 's4', status: 502 }),
      ],
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.user.delete({ where: { id: userId } }).catch(() => {});
    await prisma.$disconnect();
  });

  it('rolls hits up per UTC day, leaving out bots and failed loads, and a rerun rewrites the same rows', async () => {
    const expected = [
      { date: '2025-03-01', views: 3, visitors: 2, sessions: 2, bounces: 1 },
      { date: '2025-03-02', views: 1, visitors: 1, sessions: 1, bounces: 1 },
    ];
    expect(await repo.rollup('2025-03-01', '2025-03-03')).toBe(2);
    expect(await repo.stored(site, '2025-03-01', '2025-03-03')).toEqual(expected);
    expect(await repo.rollup('2025-03-01', '2025-03-03')).toBe(2);
    expect(await repo.stored(site, '2025-03-01', '2025-03-03')).toEqual(expected);
    expect(await repo.live(site, '2025-03-01')).toEqual(expected);
    expect(await repo.oldestDay(site)).toBe('2025-03-01');
  });

  it('flags a spike only for a site with views at least 7 days before', async () => {
    const day = (d: string, projectId: string, views: number) => ({ projectId, day: new Date(d), views, visitors: views, sessions: views, bounces: 0 });
    await prisma.siteDailyStat.createMany({
      data: [
        day('2025-04-10', `${userId}-old`, 10), day('2025-04-20', `${userId}-old`, 300),
        // Launched 3 days before: its first busy day is not a spike.
        day('2025-04-17', `${userId}-new`, 10), day('2025-04-20', `${userId}-new`, 300),
      ],
    });
    const spikes = (await repo.spikes('2025-04-20')).filter((s) => s.slug.startsWith(userId));
    expect(spikes).toEqual([{ slug: `${userId}-old`, views: 300, average: 10 / 14 }]);
  });
});
