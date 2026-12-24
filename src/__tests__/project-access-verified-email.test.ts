const mockGrants: { projectId: string; kind: 'USER' | 'DOMAIN'; userId?: string; domain?: string }[] = [];
const mockUsers: Record<string, { emailVerifiedAt: Date | null }> = {};

type Clause = { kind: 'USER' | 'DOMAIN'; userId?: string; domain?: string };
jest.mock('@/lib/prisma', () => ({
  prisma: {
    projectAccess: {
      findFirst: async ({ where }: { where: { projectId: string; OR: Clause[] } }) =>
        mockGrants.find((g) => g.projectId === where.projectId && where.OR.some((c) => c.kind === g.kind && (c.kind === 'USER' ? c.userId === g.userId : c.domain === g.domain))) ?? null,
    },
    user: { findUnique: async ({ where }: { where: { id: string } }) => mockUsers[where.id] ?? null },
  },
}));

import { ProjectAccessRepository } from '@/repositories/project-access.repository';

const repo = new ProjectAccessRepository();

beforeEach(() => {
  mockGrants.length = 0;
  mockGrants.push({ projectId: 'p1', kind: 'DOMAIN', domain: 'corp.com' }, { projectId: 'p1', kind: 'USER', userId: 'listed' });
  mockUsers.u1 = { emailVerifiedAt: null };
  mockUsers.listed = { emailVerifiedAt: null };
});

describe('ProjectAccessRepository.isAuthorized', () => {
  it('counts a domain grant only once the email is verified', async () => {
    expect(await repo.isAuthorized('p1', 'u1', 'someone@CORP.com')).toBe(false);
    mockUsers.u1.emailVerifiedAt = new Date();
    expect(await repo.isAuthorized('p1', 'u1', 'someone@CORP.com')).toBe(true);
  });

  it('counts a grant to a specific user only once their email is verified', async () => {
    expect(await repo.isAuthorized('p1', 'listed', 'listed@other.com')).toBe(false);
    mockUsers.listed.emailVerifiedAt = new Date();
    expect(await repo.isAuthorized('p1', 'listed', 'listed@other.com')).toBe(true);
  });

  it('denies a verified user with no grant', async () => {
    mockUsers.u1.emailVerifiedAt = new Date();
    expect(await repo.isAuthorized('p1', 'u1', 'someone@elsewhere.com')).toBe(false);
  });
});

describe('ProjectAccessRepository.grantStatus', () => {
  it('tells a listed but unverified user apart from someone not on the list', async () => {
    expect(await repo.grantStatus('p1', 'listed', 'listed@other.com')).toBe('unverified');
    expect(await repo.grantStatus('p1', 'u1', 'someone@elsewhere.com')).toBeNull();
    mockUsers.listed.emailVerifiedAt = new Date();
    expect(await repo.grantStatus('p1', 'listed', 'listed@other.com')).toBe('verified');
  });
});
