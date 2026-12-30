import type { Cohort, CohortMember, CohortRole, HubReviewStatus, Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { userRepository, type NewInvite, type NewUserQuotas } from '@/repositories/user.repository';
import { LIVE_WHERE, withLive } from '@/repositories/deployment.repository';

export type CohortWithCounts = Cohort & { _count: { members: number; projects: number } };

export type CohortMemberRow = CohortMember & {
  user: { id: string; email: string; name: string | null; mustResetPassword: boolean };
  /** This person's projects in this batch, made in it or added later. */
  projectCount: number;
};

export type MembershipWithCohort = CohortMember & { cohort: Cohort };

const COHORT_DEPLOYMENT_SELECT = {
  id: true, status: true, subdomain: true, containerPort: true, createdAt: true, buildStep: true, failureReason: true,
} satisfies Prisma.DeploymentSelect;

type CohortDeployment = Prisma.DeploymentGetPayload<{ select: typeof COHORT_DEPLOYMENT_SELECT }>;

export interface CohortProjectRow {
  id: string;
  name: string;
  slug: string;
  type: string;
  isPrivate: boolean;
  stoppedAt: Date | null;
  user: { id: string; email: string; name: string | null };
  /** Hub review state; null until the owner saves showcase details. */
  showcase: { reviewStatus: HubReviewStatus; isPublished: boolean; submittedAt: Date | null; reviewedAt: Date | null; verifiedAt: Date | null } | null;
  deployments: CohortDeployment[];
  /** The deployment the site serves, which may be older than the latest; null when none does. */
  liveDeployment: CohortDeployment | null;
}

/** An account, and its membership in one batch: active, ended, or null if never in it. */
export interface CohortAccount {
  id: string;
  email: string;
  suspendedAt: Date | null;
  membership: { role: CohortRole; endedAt: Date | null } | null;
}

export interface NewStudents {
  /** Accounts that exist and are not active members: added, or brought back if their membership ended. */
  existingUserIds: string[];
  /** Emails with no account: each gets an invited account. */
  invites: (NewInvite & { email: string })[];
  /** Used only when there are invites. */
  passwordHash: string;
  quotas: NewUserQuotas;
}

export interface AddedStudents {
  /** Accounts created for invites; an email registered by someone else meanwhile is missing. */
  created: { id: string; email: string }[];
  /** Everyone whose membership this call inserted or brought back. */
  addedUserIds: string[];
}

export interface ICohortRepository {
  create(data: Prisma.CohortCreateInput): Promise<Cohort>;
  update(id: string, data: Prisma.CohortUpdateInput): Promise<Cohort>;
  findById(id: string): Promise<Cohort | null>;
  findByJoinCode(joinCode: string): Promise<Cohort | null>;
  slugExists(slug: string): Promise<boolean>;
  /** Newest first, with member and project counts. */
  findAll(): Promise<CohortWithCounts[]>;
  /** Everyone who was ever in the batch, current members first. */
  listMembers(cohortId: string): Promise<CohortMemberRow[]>;
  findMember(cohortId: string, userId: string): Promise<CohortMember | null>;
  /** Adds the person, or brings back a membership that had ended, with the given role. */
  upsertMember(cohortId: string, userId: string, role: CohortRole): Promise<CohortMember>;
  endMember(cohortId: string, userId: string, at: Date): Promise<void>;
  isActiveMentor(cohortId: string, userId: string): Promise<boolean>;
  /** The user's memberships that have not ended, in batches that are not archived. */
  listActiveMemberships(userId: string): Promise<MembershipWithCohort[]>;
  /** The batch's projects with their owner, latest deployment and live deployment. */
  listProjects(cohortId: string): Promise<CohortProjectRow[]>;
  /** Puts the user's own project in the batch, only if it is in no batch. False if nothing changed. */
  addProject(projectId: string, userId: string, cohortId: string): Promise<boolean>;
  /** Takes the project out of this batch. False if it was not in it. */
  removeProject(cohortId: string, projectId: string): Promise<boolean>;
  /** Moves the project from one batch to another. False if it was not in `fromCohortId`. */
  moveProject(projectId: string, fromCohortId: string, toCohortId: string): Promise<boolean>;
  /** The accounts with these (lowercase) emails, each with its membership in this batch. */
  findAccounts(cohortId: string, emails: string[]): Promise<CohortAccount[]>;
  /**
   * In one transaction: creates the invited accounts with their invites, and makes them and the
   * existing accounts students. Active memberships are never changed.
   */
  addStudents(cohortId: string, students: NewStudents): Promise<AddedStudents>;
}

/** Membership that still counts: not ended, and the batch is not archived. */
const ACTIVE = { endedAt: null, cohort: { archivedAt: null } } satisfies Prisma.CohortMemberWhereInput;

export class CohortRepository implements ICohortRepository {
  async create(data: Prisma.CohortCreateInput): Promise<Cohort> {
    return prisma.cohort.create({ data });
  }

  async update(id: string, data: Prisma.CohortUpdateInput): Promise<Cohort> {
    return prisma.cohort.update({ where: { id }, data });
  }

  async findById(id: string): Promise<Cohort | null> {
    return prisma.cohort.findUnique({ where: { id } });
  }

  async findByJoinCode(joinCode: string): Promise<Cohort | null> {
    return prisma.cohort.findUnique({ where: { joinCode } });
  }

  async slugExists(slug: string): Promise<boolean> {
    return (await prisma.cohort.count({ where: { slug } })) > 0;
  }

  async findAll(): Promise<CohortWithCounts[]> {
    return prisma.cohort.findMany({
      orderBy: { startsAt: 'desc' },
      include: { _count: { select: { members: { where: { endedAt: null } }, projects: true } } },
    });
  }

  async listMembers(cohortId: string): Promise<CohortMemberRow[]> {
    const [members, counts] = await Promise.all([
      prisma.cohortMember.findMany({
        where: { cohortId },
        include: { user: { select: { id: true, email: true, name: true, mustResetPassword: true } } },
        orderBy: [{ endedAt: { sort: 'asc', nulls: 'first' } }, { role: 'desc' }, { joinedAt: 'asc' }],
      }),
      prisma.project.groupBy({ by: ['userId'], where: { cohortId }, _count: { _all: true } }),
    ]);
    const byUser = new Map(counts.map((c) => [c.userId, c._count._all]));
    return members.map((m) => ({ ...m, projectCount: byUser.get(m.userId) ?? 0 }));
  }

  async findMember(cohortId: string, userId: string): Promise<CohortMember | null> {
    return prisma.cohortMember.findUnique({ where: { cohortId_userId: { cohortId, userId } } });
  }

  async upsertMember(cohortId: string, userId: string, role: CohortRole): Promise<CohortMember> {
    return prisma.cohortMember.upsert({
      where: { cohortId_userId: { cohortId, userId } },
      create: { cohortId, userId, role },
      update: { role, endedAt: null },
    });
  }

  async endMember(cohortId: string, userId: string, at: Date): Promise<void> {
    await prisma.cohortMember.updateMany({ where: { cohortId, userId, endedAt: null }, data: { endedAt: at } });
  }

  async isActiveMentor(cohortId: string, userId: string): Promise<boolean> {
    return (await prisma.cohortMember.count({ where: { cohortId, userId, role: 'MENTOR', ...ACTIVE } })) > 0;
  }

  async listActiveMemberships(userId: string): Promise<MembershipWithCohort[]> {
    return prisma.cohortMember.findMany({
      where: { userId, ...ACTIVE },
      include: { cohort: true },
      orderBy: { joinedAt: 'desc' },
    });
  }

  async listProjects(cohortId: string): Promise<CohortProjectRow[]> {
    const [projects, live] = await Promise.all([
      prisma.project.findMany({
        where: { cohortId },
        select: {
          id: true,
          name: true,
          slug: true,
          type: true,
          isPrivate: true,
          stoppedAt: true,
          user: { select: { id: true, email: true, name: true } },
          showcase: { select: { reviewStatus: true, isPublished: true, submittedAt: true, reviewedAt: true, verifiedAt: true } },
          deployments: { orderBy: { createdAt: 'desc' }, take: 1, select: COHORT_DEPLOYMENT_SELECT },
        },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.deployment.findMany({ where: { ...LIVE_WHERE, project: { cohortId } }, select: { ...COHORT_DEPLOYMENT_SELECT, projectId: true } }),
    ]);
    return withLive(projects, live);
  }

  // Each is one conditional UPDATE, so double clicks and a student racing an admin can't both win.
  async addProject(projectId: string, userId: string, cohortId: string): Promise<boolean> {
    const { count } = await prisma.project.updateMany({ where: { id: projectId, userId, cohortId: null }, data: { cohortId } });
    return count > 0;
  }

  async removeProject(cohortId: string, projectId: string): Promise<boolean> {
    const { count } = await prisma.project.updateMany({ where: { id: projectId, cohortId }, data: { cohortId: null } });
    return count > 0;
  }

  async moveProject(projectId: string, fromCohortId: string, toCohortId: string): Promise<boolean> {
    const { count } = await prisma.project.updateMany({ where: { id: projectId, cohortId: fromCohortId }, data: { cohortId: toCohortId } });
    return count > 0;
  }

  async findAccounts(cohortId: string, emails: string[]): Promise<CohortAccount[]> {
    const users = await prisma.user.findMany({
      where: { email: { in: emails } },
      select: { id: true, email: true, suspendedAt: true, cohortMemberships: { where: { cohortId }, select: { role: true, endedAt: true } } },
    });
    return users.map(({ cohortMemberships, ...user }) => ({ ...user, membership: cohortMemberships[0] ?? null }));
  }

  async addStudents(cohortId: string, { existingUserIds, invites, passwordHash, quotas }: NewStudents): Promise<AddedStudents> {
    return prisma.$transaction(async (tx) => {
      const created = invites.length ? await userRepository.createMany(invites, passwordHash, quotas, tx) : [];
      const inserted = await tx.cohortMember.createManyAndReturn({
        data: [...existingUserIds, ...created.map((u) => u.id)].map((userId) => ({ cohortId, userId, role: 'STUDENT' as const })),
        skipDuplicates: true,
        select: { userId: true },
      });
      // Only ended rows: someone made a mentor a moment ago must not be turned into a student.
      const ended = { cohortId, endedAt: { not: null } } satisfies Prisma.CohortMemberWhereInput;
      // ponytail: a row someone else revives between this read and the update below is still reported as added; switch to a raw UPDATE … RETURNING if audit rows must be exact.
      const revived = await tx.cohortMember.findMany({ where: { ...ended, userId: { in: existingUserIds } }, select: { userId: true } });
      await tx.cohortMember.updateMany({
        where: { ...ended, userId: { in: revived.map((r) => r.userId) } },
        data: { role: 'STUDENT', endedAt: null },
      });
      return { created, addedUserIds: [...inserted, ...revived].map((r) => r.userId) };
    });
  }
}

export const cohortRepository = new CohortRepository();
