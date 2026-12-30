const findUnique = jest.fn();

jest.mock('@/lib/prisma', () => {
  const tx = {
    $executeRaw: () => Promise.resolve(1),
    project: { count: () => Promise.resolve(0), create: ({ data }: { data: unknown }) => Promise.resolve(data) },
  };
  return {
    prisma: {
      project: { findUnique: (...args: unknown[]) => findUnique(...args) },
      $transaction: (fn: (t: typeof tx) => unknown) => fn(tx),
    },
  };
});

import { projectRepository } from '@/repositories/project.repository';
import { isReservedSlug } from '@/lib/reserved-slugs';

const base = { source: 'GITHUB' as const, githubUrl: 'https://github.com/a/b' };

describe('slugs that would take a platform Docker name', () => {
  beforeEach(() => findUnique.mockResolvedValue(null));

  // `caddy` would make the tenant container `dropdeploy-caddy`, the edge for every site.
  it.each(['Caddy', 'caddy!', ' caddy ', 'CADDY'])('%j does not get the slug caddy', async (name) => {
    const project = await projectRepository.create('u1', { ...base, name }, 5);
    expect(project?.slug).toBe('caddy-1');
  });

  it('does not give out the tenant network name', async () => {
    const project = await projectRepository.create('u1', { ...base, name: 'Tenants' }, 5);
    expect(project?.slug).toBe('tenants-1');
  });

  it('does not give out the PocketBase container name', async () => {
    const project = await projectRepository.create('u1', { ...base, name: 'PocketBase' }, 5);
    expect(project?.slug).toBe('pocketbase-1');
  });
});

// db.<BASE_DOMAIN> is the shared PocketBase (infra/caddy/sites/pocketbase.caddy).
describe('isReservedSlug', () => {
  it.each(['db', 'DB'])('reserves %j', (slug) => expect(isReservedSlug(slug)).toBe(true));
  // /explore/courses/<slug> holds the public course pages.
  it('reserves courses', () => expect(isReservedSlug('courses')).toBe(true));
});
