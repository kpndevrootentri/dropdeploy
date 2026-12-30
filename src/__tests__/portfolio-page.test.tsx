const mockGetPortfolio = jest.fn();
jest.mock('@/services/showcase/showcase.service', () => ({ showcaseService: { getPortfolio: (h: string) => mockGetPortfolio(h) } }));
jest.mock('next/navigation', () => ({ notFound: () => { throw new Error('NEXT_NOT_FOUND'); } }));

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
});
