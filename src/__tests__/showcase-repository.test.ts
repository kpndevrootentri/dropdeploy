const mockFindMany = jest.fn<Promise<unknown[]>, [Record<string, unknown>]>(async () => []);
const mockFindFirst = jest.fn<Promise<unknown>, [Record<string, unknown>]>(async () => null);
jest.mock('@/lib/prisma', () => ({
  prisma: {
    projectShowcase: {
      findMany: (args: Record<string, unknown>) => mockFindMany(args),
      findFirst: (args: Record<string, unknown>) => mockFindFirst(args),
      count: async () => 0,
    },
  },
}));

import { showcaseRepository } from '@/repositories/showcase.repository';

const PRIVATE_FIELDS = ['reviewNote', 'reviewerId', 'reviewChecks', 'reviewStatus', 'submittedAt', 'reviewedAt'];

describe('ShowcaseRepository public reads', () => {
  it('never select the mentor review fields', async () => {
    await showcaseRepository.findPublished();
    await showcaseRepository.findBySlug('shop');
    for (const args of [mockFindMany.mock.calls[0][0], mockFindFirst.mock.calls[0][0]]) {
      const select = args.select as Record<string, unknown>;
      expect(select).toBeDefined();
      expect(args.include).toBeUndefined();
      for (const field of PRIVATE_FIELDS) expect(select).not.toHaveProperty(field);
    }
  });
});
