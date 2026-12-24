/**
 * Fires parallel creates at a real Postgres to check each quota holds under a race. Skipped unless
 * TEST_DATABASE_URL names a throwaway database with the schema pushed (npx prisma db push); it deletes what it seeds.
 */
export {};

const url = process.env.TEST_DATABASE_URL;
const maybe = url ? describe : describe.skip;

maybe('per-user quota locks on Postgres', () => {
  let prisma: typeof import('@/lib/prisma').prisma;
  let domains: typeof import('@/repositories/domain.repository').domainRepository;
  let tokens: typeof import('@/repositories/api-token.repository').apiTokenRepository;
  const userId = `dbtest-${Date.now()}`;
  const projectId = `${userId}-site`;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma } = await import('@/lib/prisma'));
    ({ domainRepository: domains } = await import('@/repositories/domain.repository'));
    ({ apiTokenRepository: tokens } = await import('@/repositories/api-token.repository'));
    await prisma.user.create({ data: { id: userId, email: `${userId}@test.invalid`, passwordHash: 'x' } });
    await prisma.project.create({ data: { id: projectId, userId, name: 'site', slug: projectId, source: 'UPLOAD', type: 'STATIC' } });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.user.delete({ where: { id: userId } }).catch(() => {});
    await prisma.$disconnect();
  });

  it('lets exactly one of many parallel domain adds through a quota of 1', async () => {
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      domains.create({ hostname: `${userId}-${i}.example.com`, projectId, verificationToken: `t${i}` }, userId, 1)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await domains.countByUser(userId)).toBe(1);
  });

  it('lets exactly the limit of parallel API token creates through', async () => {
    const now = new Date();
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      tokens.create({ userId, name: `t${i}`, tokenHash: `${userId}-${i}`, prefix: 'ent_x', scope: 'DEPLOY', expiresAt: null }, 2, now)));
    expect(results.filter(Boolean)).toHaveLength(2);
  });

});
