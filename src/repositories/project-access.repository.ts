import type { ProjectAccess } from '@prisma/client';
import { prisma } from '@/lib/prisma';

/** A USER access entry joined with the granted user's identity for display. */
export interface ProjectAccessEntry {
  id: string;
  kind: 'USER' | 'DOMAIN';
  userId: string | null;
  domain: string | null;
  email: string | null;
  avatarUrl: string | null;
  /** For a USER entry, whether that user's email is verified (access counts only then); null for a domain. */
  emailVerified: boolean | null;
  createdAt: Date;
}

export interface IProjectAccessRepository {
  listByProject(projectId: string): Promise<ProjectAccessEntry[]>;
  findById(id: string): Promise<ProjectAccess | null>;
  addUser(projectId: string, userId: string): Promise<ProjectAccess>;
  addDomain(projectId: string, domain: string): Promise<ProjectAccess>;
  delete(id: string): Promise<void>;
  /**
   * True if the given user (by id) or email domain is explicitly granted access
   * to the project and the user's email is verified. The owner check is
   * handled separately by the caller.
   */
  isAuthorized(projectId: string, userId: string, email: string): Promise<boolean>;
  /**
   * Whether the user (by id) or their email domain is on the project's access list,
   * and if so whether their email is verified: 'verified', 'unverified' or null.
   */
  grantStatus(projectId: string, userId: string, email: string): Promise<'verified' | 'unverified' | null>;
}

export class ProjectAccessRepository implements IProjectAccessRepository {
  async listByProject(projectId: string): Promise<ProjectAccessEntry[]> {
    const rows = await prisma.projectAccess.findMany({
      where: { projectId },
      orderBy: { createdAt: 'asc' },
      include: { user: { select: { email: true, emailVerifiedAt: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      userId: r.userId,
      domain: r.domain,
      email: r.user?.email ?? null,
      avatarUrl: null,
      emailVerified: r.user ? r.user.emailVerifiedAt !== null : null,
      createdAt: r.createdAt,
    }));
  }

  async findById(id: string): Promise<ProjectAccess | null> {
    return prisma.projectAccess.findUnique({ where: { id } });
  }

  async addUser(projectId: string, userId: string): Promise<ProjectAccess> {
    return prisma.projectAccess.create({
      data: { projectId, kind: 'USER', userId },
    });
  }

  async addDomain(projectId: string, domain: string): Promise<ProjectAccess> {
    return prisma.projectAccess.create({
      data: { projectId, kind: 'DOMAIN', domain },
    });
  }

  async delete(id: string): Promise<void> {
    await prisma.projectAccess.delete({ where: { id } });
  }

  async isAuthorized(projectId: string, userId: string, email: string): Promise<boolean> {
    return (await this.grantStatus(projectId, userId, email)) === 'verified';
  }

  async grantStatus(projectId: string, userId: string, email: string): Promise<'verified' | 'unverified' | null> {
    const domain = email.includes('@') ? email.split('@').pop()!.toLowerCase() : null;
    const match = await prisma.projectAccess.findFirst({
      where: {
        projectId,
        OR: [
          { kind: 'USER', userId },
          ...(domain ? [{ kind: 'DOMAIN' as const, domain }] : []),
        ],
      },
      select: { id: true },
    });
    if (!match) return null;
    // Grants name an email address or domain, so they count only for an address the user has proven they own.
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { emailVerifiedAt: true } });
    return user?.emailVerifiedAt ? 'verified' : 'unverified';
  }
}

export const projectAccessRepository = new ProjectAccessRepository();
