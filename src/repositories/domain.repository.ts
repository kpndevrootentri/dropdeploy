import type { CustomDomain, DomainStatus, Prisma } from '@prisma/client';
import { ADVISORY_LOCK_SCOPE, prisma } from '@/lib/prisma';
import { RECHECKABLE_STATUSES } from '@/lib/domain-status';

/** The minimum a request needs to route a custom host to a container. */
export interface DomainRoute {
  hostname: string;
  /** Project slug — equals `Deployment.subdomain`, the proxy's routing key. */
  slug: string;
  status: DomainStatus;
  isPrimary: boolean;
  redirectToPrimary: boolean;
  /** Hostname of this project's primary domain, when one is ACTIVE. */
  primaryHostname: string | null;
}

/** One row of the admin domains table. */
export type AdminDomainRow = Pick<
  CustomDomain,
  'id' | 'hostname' | 'status' | 'isPrimary' | 'lastError' | 'failureCount' | 'lastCheckedAt' | 'verifiedAt' | 'createdAt'
> & { project: { id: string; name: string; slug: string; user: { email: string } } };

export interface IDomainRepository {
  findById(id: string): Promise<CustomDomain | null>;
  /** Every domain on the platform, for the admin panel. */
  listAll(): Promise<AdminDomainRow[]>;
  findByHostname(hostname: string): Promise<CustomDomain | null>;
  listByProject(projectId: string): Promise<CustomDomain[]>;
  /** Every domain belonging to any project owned by `userId` — for quota. */
  countByUser(userId: string): Promise<number>;
  /** Domain count per owner, for `userIds` or every user. Owners with no domains are absent. */
  countByUsers(userIds?: string[]): Promise<Map<string, number>>;
  /** Null when `userId` already has `quota` domains; the count and insert are serialized per user. */
  create(data: { hostname: string; projectId: string; verificationToken: string }, userId: string, quota: number): Promise<CustomDomain | null>;
  update(id: string, data: Prisma.CustomDomainUpdateInput): Promise<CustomDomain>;
  delete(id: string): Promise<void>;
  /** Clears `isPrimary` on the project's other domains, then sets it on `id`. */
  setPrimary(projectId: string, id: string): Promise<CustomDomain>;
  /**
   * Routing lookup for the proxy hot path. Returns null for unknown hosts so
   * the caller can negative-cache them.
   */
  findRoute(hostname: string): Promise<DomainRoute | null>;
  /**
   * Domains due for a background DNS re-check: anything not yet terminal,
   * oldest check first.
   */
  findDueForRecheck(olderThan: Date, limit: number): Promise<CustomDomain[]>;
}

export class DomainRepository implements IDomainRepository {
  async findById(id: string): Promise<CustomDomain | null> {
    return prisma.customDomain.findUnique({ where: { id } });
  }

  async listAll(): Promise<AdminDomainRow[]> {
    return prisma.customDomain.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        hostname: true,
        status: true,
        isPrimary: true,
        lastError: true,
        failureCount: true,
        lastCheckedAt: true,
        verifiedAt: true,
        createdAt: true,
        project: { select: { id: true, name: true, slug: true, user: { select: { email: true } } } },
      },
    });
  }

  async findByHostname(hostname: string): Promise<CustomDomain | null> {
    return prisma.customDomain.findUnique({ where: { hostname } });
  }

  async listByProject(projectId: string): Promise<CustomDomain[]> {
    return prisma.customDomain.findMany({
      where: { projectId },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
    });
  }

  async countByUser(userId: string): Promise<number> {
    return prisma.customDomain.count({ where: { project: { userId } } });
  }

  async countByUsers(userIds?: string[]): Promise<Map<string, number>> {
    // A domain has no owner column, so the database counts per project and only projects with domains come back.
    const projects = await prisma.project.findMany({
      where: { userId: userIds ? { in: userIds } : undefined, customDomains: { some: {} } },
      select: { userId: true, _count: { select: { customDomains: true } } },
    });
    const counts = new Map<string, number>();
    for (const { userId, _count } of projects) counts.set(userId, (counts.get(userId) ?? 0) + _count.customDomains);
    return counts;
  }

  async create(data: { hostname: string; projectId: string; verificationToken: string }, userId: string, quota: number): Promise<CustomDomain | null> {
    return prisma.$transaction(async (tx) => {
      // Held until the transaction ends, so parallel adds by one user cannot all pass the count.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADVISORY_LOCK_SCOPE.domainQuota}::int4, hashtext(${userId}))`;
      if ((await tx.customDomain.count({ where: { project: { userId } } })) >= quota) return null;
      return tx.customDomain.create({ data });
    });
  }

  async update(id: string, data: Prisma.CustomDomainUpdateInput): Promise<CustomDomain> {
    return prisma.customDomain.update({ where: { id }, data });
  }

  async delete(id: string): Promise<void> {
    await prisma.customDomain.delete({ where: { id } });
  }

  async setPrimary(projectId: string, id: string): Promise<CustomDomain> {
    // One transaction so the project is never left with zero or two primaries.
    const [, updated] = await prisma.$transaction([
      prisma.customDomain.updateMany({
        where: { projectId, NOT: { id } },
        data: { isPrimary: false },
      }),
      prisma.customDomain.update({ where: { id }, data: { isPrimary: true } }),
    ]);
    return updated;
  }

  async findRoute(hostname: string): Promise<DomainRoute | null> {
    const row = await prisma.customDomain.findUnique({
      where: { hostname },
      select: {
        hostname: true,
        status: true,
        isPrimary: true,
        redirectToPrimary: true,
        project: {
          select: {
            slug: true,
            customDomains: {
              where: { isPrimary: true, status: 'ACTIVE' },
              select: { hostname: true },
              take: 1,
            },
          },
        },
      },
    });
    if (!row) return null;
    return {
      hostname: row.hostname,
      slug: row.project.slug,
      status: row.status,
      isPrimary: row.isPrimary,
      redirectToPrimary: row.redirectToPrimary,
      primaryHostname: row.project.customDomains[0]?.hostname ?? null,
    };
  }

  async findDueForRecheck(olderThan: Date, limit: number): Promise<CustomDomain[]> {
    return prisma.customDomain.findMany({
      where: {
        status: { in: RECHECKABLE_STATUSES },
        OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: olderThan } }],
      },
      orderBy: { lastCheckedAt: { sort: 'asc', nulls: 'first' } },
      take: limit,
    });
  }
}

export const domainRepository = new DomainRepository();
