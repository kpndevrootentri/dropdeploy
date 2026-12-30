import type { Project, Prisma, ProjectType, SourceType } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { isReservedSlug } from '@/lib/reserved-slugs';
import { LIVE_WHERE, SUMMARY_SELECT, withLive, type DeploymentSummary } from '@/repositories/deployment.repository';
import type { CreateProjectDto, UpdateProjectDto } from '@/types/project.types';

const OWNER_DEPLOYMENT_SELECT = {
  id: true, status: true, createdAt: true, containerPort: true, buildStep: true, failureReason: true,
} satisfies Prisma.DeploymentSelect;

type OwnerDeployment = Prisma.DeploymentGetPayload<{ select: typeof OWNER_DEPLOYMENT_SELECT }>;

/** The orders the admin project list offers. */
export const PROJECT_SORTS = ['newest', 'oldest', 'name', 'name-desc'] as const;
export type ProjectSort = (typeof PROJECT_SORTS)[number];
// id breaks ties, so a row never shows on two pages or none.
const PROJECT_SORT_ORDER: Record<ProjectSort, Prisma.ProjectOrderByWithRelationInput[]> = {
  newest: [{ createdAt: 'desc' }, { id: 'desc' }],
  oldest: [{ createdAt: 'asc' }, { id: 'asc' }],
  name: [{ name: 'asc' }, { id: 'asc' }],
  'name-desc': [{ name: 'desc' }, { id: 'desc' }],
};

/** A project for the admin pages: its owner, its batch's name, its latest deployment and the live one. */
export type ProjectWithOwner = Project & {
  user: { id: string; email: string; role: string; suspendedAt: Date | null };
  cohort: { name: string } | null;
  deployments: OwnerDeployment[];
  /** The deployment the site serves, which may be older than the latest; null when none does. */
  liveDeployment: OwnerDeployment | null;
};

/** A project with its newest deployments and the one its site serves (null when none does), without build logs. */
export type ProjectWithLiveDeployment = Project & { deployments: DeploymentSummary[]; liveDeployment: DeploymentSummary | null };

const withOwner = {
  user: { select: { id: true, email: true, role: true, suspendedAt: true } },
  cohort: { select: { name: true } },
  deployments: { orderBy: { createdAt: 'desc' }, take: 1, select: OWNER_DEPLOYMENT_SELECT },
} satisfies Prisma.ProjectInclude;

const OWNER_LIVE_SELECT = { ...OWNER_DEPLOYMENT_SELECT, projectId: true } satisfies Prisma.DeploymentSelect;

export interface IProjectRepository {
  findById(id: string): Promise<Project | null>;
  /** The newest 5 deployments, and the live one, which may be older. */
  findByIdWithDeployments(id: string): Promise<ProjectWithLiveDeployment | null>;
  /** Each project with its newest deployment and the live one. */
  findByUserId(userId: string): Promise<ProjectWithLiveDeployment[]>;
  findBySlug(slug: string): Promise<Project | null>;
  /** Which of the given slugs belong to a project, in one query. */
  findExistingSlugs(slugs: string[]): Promise<string[]>;
  /** Newest first; only the projects in `cohortId` when it is given. */
  findAll(opts?: { cohortId?: string }): Promise<ProjectWithOwner[]>;
  /**
   * One page of findAll's rows, newest first unless `sort` says otherwise. q matches name, slug or owner email;
   * ids, when given, keeps only those projects; type keeps only that stack.
   */
  findPage(opts: { skip: number; take: number; q: string; ids?: string[]; type?: ProjectType; sort?: ProjectSort }): Promise<{ rows: ProjectWithOwner[]; total: number }>;
  /** How many projects of each stack exist, platform-wide; stacks with none are left out. */
  countByType(): Promise<Partial<Record<ProjectType, number>>>;
  /** Ids of the projects whose latest deployment failed, platform-wide; an older failure since redeployed does not count. */
  findFailedIds(): Promise<string[]>;
  /**
   * Creates the project unless its owner already has `quota` projects; returns
   * null when the quota is full. The count and the insert are atomic per user.
   */
  create(userId: string, data: CreateProjectDto & { cohortId?: string | null }, quota: number): Promise<Project | null>;
  update(id: string, data: UpdateProjectDto): Promise<Project>;
  delete(id: string): Promise<void>;
  /** Also deletes the project's notification hooks, in the same transaction. */
  transferOwner(id: string, newUserId: string): Promise<Project>;
  /** Records that the live container was stopped (a date) or started again (null). */
  setStoppedAt(id: string, stoppedAt: Date | null): Promise<void>;
  /** Health sweep writes. `updatedAt` is the project's current one, so "Last Updated" does not move. */
  setHealth(id: string, data: Partial<Pick<Project, 'unhealthySince' | 'healthReason' | 'healthAlertedAt'>> & { updatedAt: Date }): Promise<void>;
  /** Clears Down only if it is still the incident that began at `since`; returns whether it was. */
  clearHealth(id: string, since: Date, updatedAt: Date): Promise<boolean>;
  /** Whether an admin stopped the project and whether its owner is suspended; null if there is no such project. */
  findStopState(id: string): Promise<{ stoppedAt: Date | null; user: { suspendedAt: Date | null } } | null>;
  /** Enable auto-deploy and persist the GitHub hook id (null for GitLab) + encrypted webhook secret. */
  setWebhookConfig(id: string, data: { githubHookId: string | null; webhookSecretEnc: string; webhookSecretIv: string; webhookSecretTag: string }): Promise<Project>;
  /** Disable auto-deploy and clear all webhook fields. */
  clearWebhookConfig(id: string): Promise<Project>;
  /** All auto-deploy-enabled projects of one source on a given branch (null: any branch) whose owner is not suspended (webhook fan-out). */
  findAutoDeployByBranch(branch: string | null, source: SourceType): Promise<(Project & { user: { role: string } })[]>;
}

export class ProjectRepository implements IProjectRepository {
  async findById(id: string): Promise<Project | null> {
    return prisma.project.findUnique({ where: { id } });
  }

  async findByIdWithDeployments(id: string): Promise<ProjectWithLiveDeployment | null> {
    const [project, liveDeployment] = await Promise.all([
      prisma.project.findUnique({
        where: { id },
        include: {
          deployments: { orderBy: { createdAt: 'desc' }, take: 5, select: SUMMARY_SELECT },
        },
      }),
      prisma.deployment.findFirst({ where: { ...LIVE_WHERE, projectId: id }, select: SUMMARY_SELECT }),
    ]);
    return project && { ...project, liveDeployment };
  }

  async findByUserId(userId: string): Promise<ProjectWithLiveDeployment[]> {
    const [projects, live] = await Promise.all([
      prisma.project.findMany({
        where: { userId },
        include: {
          deployments: { orderBy: { createdAt: 'desc' }, take: 1, select: SUMMARY_SELECT },
        },
      }),
      prisma.deployment.findMany({ where: { ...LIVE_WHERE, project: { userId } }, select: SUMMARY_SELECT }),
    ]);
    return withLive(projects, live);
  }

  async findBySlug(slug: string): Promise<Project | null> {
    return prisma.project.findUnique({ where: { slug } });
  }

  async findExistingSlugs(slugs: string[]): Promise<string[]> {
    const rows = await prisma.project.findMany({ where: { slug: { in: slugs } }, select: { slug: true } });
    return rows.map((r) => r.slug);
  }

  async findAll({ cohortId }: { cohortId?: string } = {}): Promise<ProjectWithOwner[]> {
    const where = cohortId ? { cohortId } : undefined;
    const [projects, live] = await Promise.all([
      prisma.project.findMany({ where, include: withOwner, orderBy: { createdAt: 'desc' } }),
      prisma.deployment.findMany({ where: { ...LIVE_WHERE, project: where }, select: OWNER_LIVE_SELECT }),
    ]);
    return withLive(projects, live);
  }

  async findPage({ skip, take, q, ids, type, sort = 'newest' }: { skip: number; take: number; q: string; ids?: string[]; type?: ProjectType; sort?: ProjectSort }): Promise<{ rows: ProjectWithOwner[]; total: number }> {
    const where: Prisma.ProjectWhereInput = {
      ...(q && {
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { slug: { contains: q, mode: 'insensitive' } },
          { user: { email: { contains: q, mode: 'insensitive' } } },
        ],
      }),
      // ponytail: an IN-list of ids, fine for thousands of projects; switch to a SQL subquery if it reaches tens of thousands.
      ...(ids && { id: { in: ids } }),
      ...(type && { type }),
    };
    const [rows, total] = await Promise.all([
      prisma.project.findMany({ where, include: withOwner, orderBy: PROJECT_SORT_ORDER[sort], skip, take }),
      prisma.project.count({ where }),
    ]);
    const live = await prisma.deployment.findMany({ where: { ...LIVE_WHERE, projectId: { in: rows.map((r) => r.id) } }, select: OWNER_LIVE_SELECT });
    return { rows: withLive(rows, live), total };
  }

  async countByType(): Promise<Partial<Record<ProjectType, number>>> {
    const groups = await prisma.project.groupBy({ by: ['type'], _count: { _all: true } });
    return Object.fromEntries(groups.map((g) => [g.type, g._count._all]));
  }

  async findFailedIds(): Promise<string[]> {
    // One (project_id, created_at) index probe per project, rather than reading every deployment.
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      SELECT p.id FROM projects p
      CROSS JOIN LATERAL (
        SELECT d.status FROM deployments d WHERE d.project_id = p.id ORDER BY d.created_at DESC LIMIT 1
      ) latest
      WHERE latest.status = 'FAILED'`;
    return rows.map((r) => r.id);
  }

  async create(userId: string, data: CreateProjectDto & { cohortId?: string | null }, quota: number): Promise<Project | null> {
    const slug = await this.generateUniqueSlug(data.name);
    return prisma.$transaction(async (tx) => {
      // Held until the transaction ends, so two parallel creates by one user cannot both pass the count.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
      if ((await tx.project.count({ where: { userId } })) >= quota) return null;
      return tx.project.create({
        data: {
          userId,
          name: data.name,
          description: data.description,
          slug,
          source: data.source,
          githubUrl: data.githubUrl,
          type: data.type ?? 'STATIC',
          branch: data.branch ?? 'main',
          useStaticHosting: data.useStaticHosting ?? false,
          isPrivate: data.isPrivate ?? false,
          cohortId: data.cohortId ?? null,
        },
      });
    });
  }

  async update(id: string, data: UpdateProjectDto): Promise<Project> {
    return prisma.project.update({
      where: { id },
      data: data as Prisma.ProjectUpdateInput,
    });
  }

  async delete(id: string): Promise<void> {
    await prisma.project.delete({ where: { id } });
  }

  async transferOwner(id: string, newUserId: string): Promise<Project> {
    // The hooks post to the previous owner's channels; the new owner adds their own.
    const [, project] = await prisma.$transaction([
      prisma.notificationHook.deleteMany({ where: { projectId: id } }),
      prisma.project.update({ where: { id }, data: { userId: newUserId } }),
    ]);
    return project;
  }

  async setStoppedAt(id: string, stoppedAt: Date | null): Promise<void> {
    await prisma.project.update({ where: { id }, data: { stoppedAt } });
  }

  async setHealth(id: string, data: Partial<Pick<Project, 'unhealthySince' | 'healthReason' | 'healthAlertedAt'>> & { updatedAt: Date }): Promise<void> {
    // updateMany: a project deleted since the sweep read it is no error.
    await prisma.project.updateMany({ where: { id }, data });
  }

  async clearHealth(id: string, since: Date, updatedAt: Date): Promise<boolean> {
    const { count } = await prisma.project.updateMany({
      where: { id, unhealthySince: since },
      data: { unhealthySince: null, healthReason: null, updatedAt },
    });
    return count > 0;
  }

  async findStopState(id: string): Promise<{ stoppedAt: Date | null; user: { suspendedAt: Date | null } } | null> {
    return prisma.project.findUnique({ where: { id }, select: { stoppedAt: true, user: { select: { suspendedAt: true } } } });
  }

  async setWebhookConfig(
    id: string,
    data: { githubHookId: string | null; webhookSecretEnc: string; webhookSecretIv: string; webhookSecretTag: string },
  ): Promise<Project> {
    return prisma.project.update({
      where: { id },
      data: { autoDeploy: true, ...data },
    });
  }

  async clearWebhookConfig(id: string): Promise<Project> {
    return prisma.project.update({
      where: { id },
      data: {
        autoDeploy: false,
        githubHookId: null,
        webhookSecretEnc: null,
        webhookSecretIv: null,
        webhookSecretTag: null,
      },
    });
  }

  async findAutoDeployByBranch(branch: string | null, source: SourceType): Promise<(Project & { user: { role: string } })[]> {
    return prisma.project.findMany({
      // A suspended owner must not be able to rebuild their site with a git push.
      where: { autoDeploy: true, source, branch: branch ?? undefined, user: { suspendedAt: null } },
      include: { user: { select: { role: true } } }, // the owner's role, for the per-owner push limit
    });
  }

  private async generateUniqueSlug(base: string): Promise<string> {
    const slugBase = base
      .toLowerCase()
      .trim()
      .replace(/[^\w\s-]/g, '')
      .replace(/[\s_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'project';
    let slug = slugBase;
    let counter = 0;
    // A reserved name gets a numeric suffix like any taken one: `admin` → `admin-1`.
    while (isReservedSlug(slug) || (await this.findBySlug(slug))) {
      counter += 1;
      slug = `${slugBase}-${counter}`;
    }
    return slug;
  }
}

export const projectRepository = new ProjectRepository();
