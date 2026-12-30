const mockFindMany = jest.fn<Promise<unknown[]>, [Record<string, unknown>]>(async () => []);
const mockFindFirst = jest.fn<Promise<unknown>, [Record<string, unknown>]>(async () => null);
const mockCount = jest.fn<Promise<number>, [Record<string, unknown>]>(async () => 0);
const mockUserFindFirst = jest.fn<Promise<unknown>, [Record<string, unknown>]>(async () => null);
jest.mock('@/lib/prisma', () => ({
  prisma: {
    projectShowcase: {
      findMany: (args: Record<string, unknown>) => mockFindMany(args),
      findFirst: (args: Record<string, unknown>) => mockFindFirst(args),
      count: (args: Record<string, unknown>) => mockCount(args),
    },
    user: { findFirst: (args: Record<string, unknown>) => mockUserFindFirst(args) },
  },
}));

import { showcaseRepository } from '@/repositories/showcase.repository';

const PRIVATE_FIELDS = ['reviewNote', 'reviewerId', 'reviewStatus', 'submittedAt', 'reviewedAt'];

const row = (reviewer: unknown) => ({
  id: 's1', tags: ['wordpress'], reviewChecks: [], verifiedAt: new Date(), reviewer,
  project: { id: 'p1', name: 'Shop', slug: 'shop', type: 'WORDPRESS', githubUrl: null, user: { name: 'Anjali R.', handle: 'anjali' } },
});

beforeEach(() => { mockFindMany.mockClear(); mockFindFirst.mockClear(); mockUserFindFirst.mockClear(); });

describe('ShowcaseRepository public reads', () => {
  it('select no review internals and no email, and only verified entries of consenting owners on live public sites', async () => {
    await showcaseRepository.findPublished({ cohortId: 'c1' });
    await showcaseRepository.findBySlug('shop');
    for (const args of [mockFindMany.mock.calls[0][0], mockFindFirst.mock.calls[0][0]]) {
      const select = args.select as Record<string, { select: Record<string, unknown> }>;
      for (const field of PRIVATE_FIELDS) expect(select).not.toHaveProperty(field);
      expect(select.reviewer.select).toEqual({ name: true, mentorNameConsentAt: true });
      expect(select.project.select.user).toEqual({ select: { name: true, handle: true } });
      expect(args.where).toMatchObject({
        isPublished: true,
        reviewStatus: 'VERIFIED',
        project: { isPrivate: false, stoppedAt: null, unhealthySince: null, user: { publicProfileAt: { not: null } } },
      });
    }
    expect(mockFindMany.mock.calls[0][0].where).toMatchObject({ project: { cohortId: 'c1' } });
    await showcaseRepository.findPublished({ courseId: 'k1' });
    expect(mockFindMany.mock.calls[1][0].where).toMatchObject({ reviewStatus: 'VERIFIED', project: { isPrivate: false, cohort: { courseId: 'k1' } } });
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
