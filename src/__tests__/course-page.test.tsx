const mockGetBySlug = jest.fn();
jest.mock('@/services/course', () => ({ courseService: { getBySlug: (s: string) => mockGetBySlug(s) } }));
jest.mock('@/services/showcase/showcase.service', () => ({ showcaseService: { getPublished: async () => ({ items: [], total: 0 }) } }));
jest.mock('next/navigation', () => ({ notFound: () => { throw new Error('NEXT_NOT_FOUND'); } }));

const mockSession = jest.fn(async (): Promise<unknown> => null);
jest.mock('@/lib/get-session', () => ({ getSessionFromCookies: () => mockSession() }));

import { renderToStaticMarkup } from 'react-dom/server';
import CoursePage from '@/app/explore/courses/[slug]/page';
import { NotFoundError } from '@/lib/errors';

const params = (slug: string) => ({ params: Promise.resolve({ slug }) });

describe('/explore/courses/[slug]', () => {
  beforeEach(() => mockGetBySlug.mockReset());

  it('404s an unknown course and lets other errors through', async () => {
    mockGetBySlug.mockRejectedValueOnce(new NotFoundError('Course'));
    await expect(CoursePage(params('nope'))).rejects.toThrow('NEXT_NOT_FOUND');
    mockGetBySlug.mockRejectedValueOnce(new Error('database down'));
    await expect(CoursePage(params('dm'))).rejects.toThrow('database down');
  });

  it('offers Sign in, or the viewer their own dashboard', async () => {
    mockGetBySlug.mockResolvedValue({ id: 'k1', slug: 'dm', name: 'Digital Marketing', description: null, entriUrl: null });
    expect(renderToStaticMarkup(await CoursePage(params('dm')))).toContain('Sign in');
    mockSession.mockResolvedValueOnce({ email: 'viewer@example.com' });
    const html = renderToStaticMarkup(await CoursePage(params('dm')));
    expect(html).toContain('Dashboard, viewer');
    expect(html).not.toContain('Sign in');
    expect(html).not.toContain('example.com');
  });
});
