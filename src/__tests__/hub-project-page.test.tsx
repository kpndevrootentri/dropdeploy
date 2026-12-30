/**
 * @jest-environment jsdom
 */
import { cleanup, render, screen } from '@testing-library/react';

const mockShowcase = {
  project: { type: 'STATIC', name: 'Site', slug: 'site', user: { name: 'Ada', handle: 'ada' } },
  shortDescription: 'A site', tags: [], viewCount: 0, liveUrl: null, repoUrl: null, contactUrl: null, publishedAt: null,
  verifiedAt: null, reviewChecks: [], verifiedBy: null, course: null as null | { name: string; slug: string }, howBuilt: null as string | null,
};
const mockGetProject = jest.fn(async () => mockShowcase);
const mockCourses = jest.fn(async (): Promise<unknown[]> => []);
jest.mock('next/navigation', () => ({ notFound: () => { throw new Error('not found'); } }));
jest.mock('@/lib/get-session', () => ({ getSessionFromCookies: async () => null }));
jest.mock('@/repositories/showcase.repository', () => ({ showcaseRepository: {} }));
jest.mock('@/services/course', () => ({ courseService: { list: () => mockCourses() } }));
jest.mock('@/services/showcase/showcase.service', () => ({ showcaseService: { getPublicBySlug: () => mockGetProject() } }));

import ExploreProjectPage from '@/app/explore/[slug]/page';
import { NotFoundError } from '@/lib/errors';

const open = async (): Promise<void> => { render(await ExploreProjectPage({ params: Promise.resolve({ slug: 'site' }) })); };

describe('/explore/[slug]', () => {
  it('names the course and links to its page', async () => {
    mockShowcase.course = { name: 'Digital Marketing', slug: 'dm' };
    mockCourses.mockResolvedValueOnce([{ id: 'k1' }]);
    await open();
    expect(screen.getByText('Digital Marketing')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'See the Digital Marketing course' }).getAttribute('href')).toBe('/explore/courses/dm');
    expect(screen.getByRole('link', { name: 'Courses' }).getAttribute('href')).toBe('/explore#courses');
  });

  it('says nothing about a course when the owner does not show one', async () => {
    mockShowcase.course = null;
    await open();
    expect(screen.queryByText(/Want to build something like this/)).toBeNull();
    expect(screen.queryByRole('link', { name: 'Courses' })).toBeNull();
  });

  it('is a 404 only for a project that is not there, not for a failed query', async () => {
    mockGetProject.mockRejectedValueOnce(new NotFoundError('Showcase'));
    await expect(open()).rejects.toThrow('not found');
    mockGetProject.mockRejectedValueOnce(new Error('database down'));
    await expect(open()).rejects.toThrow('database down');
  });

  it('shows how it was built as text, never HTML, and hides it when empty', async () => {
    mockShowcase.howBuilt = '<img src=x onerror=alert(1)>\nHard part: menus';
    await open();
    expect(screen.getByRole('region', { name: 'How it was built' }).textContent).toContain(mockShowcase.howBuilt);
    expect(document.querySelector('img[src="x"]')).toBeNull();
    cleanup();
    mockShowcase.howBuilt = null;
    await open();
    expect(screen.queryByText('How it was built')).toBeNull();
    expect(screen.getByRole('region', { name: 'Skills shown' })).toBeTruthy();
  });
});
