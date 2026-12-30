const mockFindMany = jest.fn<Promise<unknown[]>, [Record<string, unknown>]>(async () => []);
const mockFindFirst = jest.fn<Promise<unknown>, [Record<string, unknown>]>(async () => null);
const mockCount = jest.fn<Promise<number>, [Record<string, unknown>]>(async () => 0);
const mockUserFindFirst = jest.fn<Promise<unknown>, [Record<string, unknown>]>(async () => null);
const mockUpsert = jest.fn<Promise<unknown>, [Record<string, unknown>]>(async () => ({}));
jest.mock('@/lib/prisma', () => ({
  prisma: {
    projectShowcase: {
      findMany: (args: Record<string, unknown>) => mockFindMany(args),
      findFirst: (args: Record<string, unknown>) => mockFindFirst(args),
      count: (args: Record<string, unknown>) => mockCount(args),
      upsert: (args: Record<string, unknown>) => mockUpsert(args),
    },
    user: { findFirst: (args: Record<string, unknown>) => mockUserFindFirst(args) },
  },
}));

import { showcaseRepository } from '@/repositories/showcase.repository';

const PRIVATE_FIELDS = ['reviewNote', 'reviewerId', 'reviewStatus', 'submittedAt', 'reviewedAt'];

const row = (reviewer: unknown, showCourseAt: Date | null = null, cohort: unknown = { course: { name: 'Digital Marketing', slug: 'dm' } }) => ({
  id: 's1', tags: ['wordpress'], reviewChecks: [], verifiedAt: new Date(), reviewer,
  project: { id: 'p1', name: 'Shop', slug: 'shop', type: 'WORDPRESS', user: { name: 'Anjali R.', handle: 'anjali', showCourseAt }, cohort },
});

beforeEach(() => { mockFindMany.mockClear(); mockFindFirst.mockClear(); mockUserFindFirst.mockClear(); });

describe('ShowcaseRepository public reads', () => {
  it('select no review internals and no email, and only verified entries of consenting owners on live public sites', async () => {
    await showcaseRepository.findPublished({ cohortId: 'c1' });
    await showcaseRepository.findBySlug('shop');
    for (const args of [mockFindMany.mock.calls[0][0], mockFindFirst.mock.calls[0][0]]) {
      const select = args.select as Record<string, { select: Record<string, unknown> }>;
      for (const field of PRIVATE_FIELDS) expect(select).not.toHaveProperty(field);
      expect(select.project.select).not.toHaveProperty('githubUrl');
      expect(select.reviewer.select).toEqual({ name: true, mentorNameConsentAt: true });
      expect(select.project.select.user).toEqual({ select: { name: true, handle: true, showCourseAt: true } });
      expect(select.project.select.cohort).toEqual({ select: { course: { select: { name: true, slug: true } } } });
      expect(args.where).toMatchObject({
        isPublished: true,
        reviewStatus: 'VERIFIED',
        project: { isPrivate: false, stoppedAt: null, unhealthySince: null, user: { publicProfileAt: { not: null } } },
      });
    }
    expect(mockFindMany.mock.calls[0][0].where).toMatchObject({ project: { cohortId: 'c1' } });
    await showcaseRepository.findPublished({ courseId: 'k1' });
    expect(mockFindMany.mock.calls[1][0].where).toMatchObject({ reviewStatus: 'VERIFIED', project: { isPrivate: false, cohort: { courseId: 'k1' }, user: { publicProfileAt: { not: null }, showCourseAt: { not: null } } } });
    expect(mockFindFirst.mock.calls[0][0].where).toMatchObject({ project: { slug: 'shop' } });
  });

  it('names the verifying mentor only with their consent', async () => {
    mockFindFirst.mockResolvedValueOnce(row({ name: 'Rahul V.', mentorNameConsentAt: new Date() }));
    expect(await showcaseRepository.findBySlug('shop')).toMatchObject({ verifiedBy: 'Rahul V.' });
    mockFindFirst.mockResolvedValueOnce(row({ name: 'Rahul V.', mentorNameConsentAt: null }));
    const hidden = await showcaseRepository.findBySlug('shop');
    expect(hidden).toMatchObject({ verifiedBy: null });
    expect(hidden).not.toHaveProperty('reviewer');
  });

  it('returns the course only with the owner’s consent, and never the consent or the batch', async () => {
    const course = { name: 'Digital Marketing', slug: 'dm' };
    mockFindMany.mockResolvedValueOnce([row(null, new Date()), row(null, null), row(null, new Date(), { course: null }), row(null, new Date(), null)]);
    const { items } = await showcaseRepository.findPublished();
    expect(items.map((i) => i.course)).toEqual([course, null, null, null]);
    for (const item of items) {
      expect(item.project).toEqual({ id: 'p1', name: 'Shop', slug: 'shop', type: 'WORDPRESS', user: { name: 'Anjali R.', handle: 'anjali' } });
    }
    expect(JSON.stringify(items)).not.toMatch(/showCourseAt|cohort/);
  });

  it('searches the description, project name, display name and handle, never the email', async () => {
    await showcaseRepository.findPublished({ q: 'anjali' });
    const match = { contains: 'anjali', mode: 'insensitive' };
    expect((mockFindMany.mock.calls[0][0].where as { OR: unknown[] }).OR).toEqual([
      { shortDescription: match }, { project: { name: match } }, { project: { user: { name: match } } }, { project: { user: { handle: match } } },
    ]);
  });
});

describe('ShowcaseRepository.isHubVisible', () => {
  it('uses the same rule as the public pages', async () => {
    mockCount.mockResolvedValueOnce(1);
    expect(await showcaseRepository.isHubVisible('p1')).toBe(true);
    expect(mockCount.mock.calls.at(-1)?.[0].where).toMatchObject({
      projectId: 'p1', isPublished: true, reviewStatus: 'VERIFIED',
      project: { isPrivate: false, stoppedAt: null, unhealthySince: null, user: { publicProfileAt: { not: null } } },
    });
  });
});

describe('ShowcaseRepository.findPortfolio', () => {
  it('returns null without consent, so the page 404s', async () => {
    expect(await showcaseRepository.findPortfolio('anjali')).toBeNull();
    expect(mockUserFindFirst.mock.calls[0][0].where).toEqual({ handle: 'anjali', publicProfileAt: { not: null } });
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it('shows the course only with its own consent', async () => {
    const user = { id: 'u1', name: 'Anjali R.', handle: 'anjali', bio: null, cohortMemberships: [{ cohort: { program: 'Digital Marketing', course: null } }] };
    mockUserFindFirst.mockResolvedValueOnce({ ...user, showCourseAt: null });
    expect(await showcaseRepository.findPortfolio('anjali')).toMatchObject({ course: null, items: [] });
    mockUserFindFirst.mockResolvedValueOnce({ ...user, showCourseAt: new Date() });
    expect(await showcaseRepository.findPortfolio('anjali')).toMatchObject({ course: 'Digital Marketing' });
    // A linked course's name wins over the batch's free-text program.
    mockUserFindFirst.mockResolvedValueOnce({ ...user, showCourseAt: new Date(), cohortMemberships: [{ cohort: { program: 'DM', course: { name: 'Digital Marketing with AI' } } }] });
    expect(await showcaseRepository.findPortfolio('anjali')).toMatchObject({ course: 'Digital Marketing with AI' });
    expect(mockFindMany.mock.calls[0][0].where).toMatchObject({ reviewStatus: 'VERIFIED', project: { userId: 'u1' } });
  });
});

describe('ShowcaseRepository howBuilt', () => {
  it('is read for one project only, never for lists', async () => {
    mockFindFirst.mockResolvedValueOnce({ ...row(null), howBuilt: 'My story' });
    expect(await showcaseRepository.findBySlug('shop')).toMatchObject({ howBuilt: 'My story' });
    expect(mockFindFirst.mock.calls[0][0].select).toMatchObject({ howBuilt: true });
    await showcaseRepository.findPublished();
    mockUserFindFirst.mockResolvedValueOnce({ id: 'u1', name: 'Anjali R.', handle: 'anjali', bio: null, showCourseAt: null, cohortMemberships: [] });
    await showcaseRepository.findPortfolio('anjali');
    expect(mockFindMany).toHaveBeenCalledTimes(2);
    for (const [args] of mockFindMany.mock.calls) expect(args.select).not.toHaveProperty('howBuilt');
  });

  it.each([['Built with WordPress'], [null], [undefined]])('writes %p as given, so an omitted value (undefined) changes nothing', async (howBuilt) => {
    await showcaseRepository.upsert('p1', { shortDescription: 'A shop', tags: ['wordpress'], isPublished: false, howBuilt });
    const args = mockUpsert.mock.calls.at(-1)?.[0] as { create: { howBuilt?: unknown }; update: { howBuilt?: unknown } };
    expect([args.create.howBuilt, args.update.howBuilt]).toEqual([howBuilt, howBuilt]);
  });
});
