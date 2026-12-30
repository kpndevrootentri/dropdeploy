const mockGetPortfolio = jest.fn();
jest.mock('@/services/showcase/showcase.service', () => ({ showcaseService: { getPortfolio: (h: string) => mockGetPortfolio(h) } }));
jest.mock('next/navigation', () => ({ notFound: () => { throw new Error('NEXT_NOT_FOUND'); } }));

const mockSession = jest.fn(async (): Promise<unknown> => null);
jest.mock('@/lib/get-session', () => ({ getSessionFromCookies: () => mockSession() }));
jest.mock('@/services/course', () => ({ courseService: { list: async () => [] } }));

import { renderToStaticMarkup } from 'react-dom/server';
import PortfolioPage, { generateMetadata } from '@/app/u/[handle]/page';
import { NotFoundError } from '@/lib/errors';

const params = (handle: string) => ({ params: Promise.resolve({ handle }) });

describe('/u/[handle]', () => {
  beforeEach(() => mockGetPortfolio.mockReset());

  it('404s only when there is no such public portfolio', async () => {
    mockGetPortfolio.mockRejectedValue(new NotFoundError('Portfolio'));
    await expect(PortfolioPage(params('nobody'))).rejects.toThrow('NEXT_NOT_FOUND');
    expect(await generateMetadata(params('nobody'))).toEqual({});
  });

  it('lets other errors through instead of caching a 404', async () => {
    mockGetPortfolio.mockRejectedValue(new Error('database down'));
    await expect(PortfolioPage(params('anjali'))).rejects.toThrow('database down');
  });

  it('shows initials and the projects, and offers Sign in, or the viewer their own dashboard', async () => {
    const item = { id: 's1', shortDescription: 'A bakery', tags: ['seo'], course: null, project: { name: 'Bakes', slug: 'bakes', user: { name: 'Anjali R.', handle: 'anjali' } } };
    mockGetPortfolio.mockResolvedValue({ name: 'Anjali R.', handle: 'anjali', bio: null, course: null, items: [item] });
    const html = renderToStaticMarkup(await PortfolioPage(params('anjali')));
    expect(html).toContain('>AR</span>');
    expect(html).toContain('href="/explore/bakes"');
    expect(html).toContain('Sign in');
    expect(html).not.toContain('/explore#courses');
    mockSession.mockResolvedValueOnce({ email: 'viewer@example.com' });
    const signedIn = renderToStaticMarkup(await PortfolioPage(params('anjali')));
    expect(signedIn).toContain('Dashboard, viewer');
    expect(signedIn).not.toContain('Sign in');
    expect(signedIn).not.toContain('example.com');
  });
});
