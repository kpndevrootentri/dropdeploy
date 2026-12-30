import type { Deployment, Project, Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import type { DownIncident } from '@/types/project.types';

export type DeploymentWithProject = Deployment & { project: Project };
/** A deployment without `buildLog`, an unbounded TEXT column that lists never show. */
export type DeploymentSummary = Omit<Deployment, 'buildLog'>;

const LIVE_CONTAINER_SELECT = {
  containerPort: true,
  project: {
    select: {
      id: true, name: true, slug: true, stoppedAt: true, unhealthySince: true, healthReason: true, healthAlertedAt: true, updatedAt: true,
      user: { select: { email: true, suspendedAt: true } },
    },
  },
} satisfies Prisma.DeploymentSelect;

/** A container the proxy is serving, with what the health sweep needs about its project. */
export type LiveContainer = Prisma.DeploymentGetPayload<{ select: typeof LIVE_CONTAINER_SELECT }>;

export const SUMMARY_SELECT = {
  id: true, status: true, containerPort: true, subdomain: true, buildStep: true, failureReason: true, commitHash: true,
  servingMethod: true, imageTag: true, rollbackOfId: true, startedAt: true, completedAt: true,
  projectId: true, createdAt: true, updatedAt: true,
} satisfies Prisma.DeploymentSelect;

/** A project's deployment the proxy serves: going live gives it the project's slug as subdomain and clears the others'. */
export const LIVE_WHERE = { status: 'DEPLOYED', subdomain: { not: null } } satisfies Prisma.DeploymentWhereInput;

/** Gives each project its deployment from `live` (rows matching LIVE_WHERE), or null. */
export function withLive<P extends { id: string }, D extends { projectId: string }>(projects: P[], live: D[]): (P & { liveDeployment: D | null })[] {
  const liveByProject = new Map(live.map((d) => [d.projectId, d]));
  return projects.map((p) => ({ ...p, liveDeployment: liveByProject.get(p.id) ?? null }));
}

export interface IDeploymentRepository {
  findById(id: string): Promise<Deployment | null>;
  findByIdWithProject(id: string): Promise<DeploymentWithProject | null>;
  /** Newest first, without build logs; the logs routes serve one on demand. */
  findByProjectId(projectId: string, limit?: number, skip?: number): Promise<DeploymentSummary[]>;
  countByProjectId(projectId: string): Promise<number>;
  create(data: { projectId: string; status?: string; rollbackOfId?: string; commitHash?: string | null }): Promise<Deployment>;
  update(id: string, data: Partial<Pick<Deployment, 'status' | 'containerPort' | 'subdomain' | 'buildStep' | 'failureReason' | 'buildLog' | 'commitHash' | 'servingMethod' | 'startedAt' | 'completedAt' | 'imageTag'>>): Promise<Deployment>;
  /** A running build's log so far, written only while it is BUILDING and without reading the row back. */
  saveBuildLog(id: string, buildLog: string): Promise<void>;
  /**
   * Starts a build attempt: moves a QUEUED deployment, or a FAILED one whose project has no newer
   * deployment (restart recovery ends a build before its stalled job comes back, and also queues the
   * deploy held behind it), to BUILDING and clears what an earlier attempt left. `createdAt` is the
   * deployment's own. Returns false, changing nothing, otherwise: BUILDING (another run has it),
   * DEPLOYED, CANCELLED, or superseded.
   */
  claimForBuild(id: string, createdAt: Date): Promise<boolean>;
  /**
   * Marks the deployment FAILED, keeping its buildStep, unless it is already DEPLOYED (the run
   * failed after going live). Returns whether it was marked; also false for a deleted row.
   */
  markFailed(id: string, data: Partial<Pick<Deployment, 'failureReason' | 'buildLog' | 'completedAt' | 'imageTag'>>): Promise<boolean>;
  /** Cancels the deployment only while it is still QUEUED (a worker may have just claimed it). Returns whether it was cancelled. */
  cancelIfQueued(id: string): Promise<boolean>;
  /**
   * Makes `deploymentId` the project's live deployment in one transaction:
   * releases the subdomain and port held by its other deployments and marks
   * this one DEPLOYED with the given serving details. The proxy resolves the
   * live deployment per request, so doing this atomically means no request
   * ever sees the project with no live deployment. Clears an admin stop older
   * than `deploymentCreatedAt` (an admin's redeploy lifts it), unless the owner is suspended.
   * Also clears Down, returning the incident it ended, if any.
   */
  activate(args: {
    deploymentId: string;
    projectId: string;
    subdomain: string;
    data: Partial<Pick<Deployment, 'containerPort' | 'servingMethod' | 'buildLog' | 'completedAt'>>;
    deploymentCreatedAt: Date;
  }): Promise<{ deployment: Deployment; endedIncident: DownIncident | null }>;
  /** DEPLOYED deployments of a project that still hold a retained image, newest first. */
  findWithRetainedImages(projectId: string): Promise<Deployment[]>;
  /** Clear subdomain on other deployments of this project so the given deployment can claim it (avoids unique constraint). */
  clearSubdomainForOtherDeployments(
    projectId: string,
    subdomain: string,
    excludeDeploymentId: string
  ): Promise<void>;
  /** Returns all host ports currently held by DEPLOYED deployments (used to avoid port collisions). */
  findActiveContainerPorts(): Promise<number[]>;
  /** Clears containerPort on all other deployments of this project (release-on-redeploy). */
  clearPortForOtherDeployments(projectId: string, excludeDeploymentId: string): Promise<void>;
  /** Returns the BUILDING deployment for the project, or null if none. */
  findBuildingDeployment(projectId: string): Promise<Deployment | null>;
  /** Returns the oldest QUEUED deployment for the project, or null if none. */
  findQueuedDeploymentForProject(projectId: string): Promise<Deployment | null>;
  /**
   * Returns one QUEUED deployment per project that has no BUILDING deployment (oldest first).
   * Used by requeueOrphanedDeployments() on worker startup and every minute.
   */
  findAllOrphanedQueuedDeployments(): Promise<Deployment[]>;
  /**
   * Marks all BUILDING deployments as FAILED with completedAt = now.
   * Called on worker startup to clean up deployments stuck from a previous crash.
   * Returns the ids of the deployments it failed.
   */
  markBuildingAsFailed(): Promise<string[]>;
  /**
   * Deployments still QUEUED or BUILDING, and every live container deployment,
   * with their project's slug: the ones whose `-next-` candidate container worker start keeps (or promotes).
   */
  findUnfinishedOrLive(): Promise<{ id: string; status: Deployment['status']; project: { slug: string } }[]>;
  /** Returns true if the project has at least one DEPLOYED deployment. */
  hasDeployedStatus(projectId: string): Promise<boolean>;
  /** Commit of the newest DEPLOYED deployment created before `before`, or null. */
  findLastDeployedCommitBefore(projectId: string, before: Date): Promise<string | null>;
  /** Whether the project's newest deployment that went live before `before` has `text` in its build log. */
  lastDeployedLogContains(projectId: string, before: Date, text: string): Promise<boolean>;
  /** The deployment the proxy serves for this subdomain (a project's slug), or null. */
  findLiveDeployment(subdomain: string): Promise<Deployment | null>;
  /** Every container the proxy serves (live, not static), in one query. */
  findLiveContainers(): Promise<LiveContainer[]>;
  /**
   * Nulls the build log of finished deployments that ended before `before`,
   * except the live one, rollback targets and each project's newest `keepLatest`.
   * Rows are kept. Returns the number of logs cleared.
   */
  clearOldBuildLogs(before: Date, keepLatest: number): Promise<number>;
}

export class DeploymentRepository implements IDeploymentRepository {
  async findById(id: string): Promise<Deployment | null> {
    return prisma.deployment.findUnique({ where: { id } });
  }

  async findByIdWithProject(id: string): Promise<DeploymentWithProject | null> {
    return prisma.deployment.findUnique({
      where: { id },
      include: { project: true },
    });
  }

  async findByProjectId(projectId: string, limit = 10, skip = 0): Promise<DeploymentSummary[]> {
    return prisma.deployment.findMany({
      select: SUMMARY_SELECT,
      where: { projectId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip,
    });
  }

  async countByProjectId(projectId: string): Promise<number> {
    return prisma.deployment.count({ where: { projectId } });
  }

  async create(data: { projectId: string; status?: string; rollbackOfId?: string; commitHash?: string | null }): Promise<Deployment> {
    return prisma.deployment.create({
      data: {
        projectId: data.projectId,
        status: (data.status as 'QUEUED') ?? 'QUEUED',
        rollbackOfId: data.rollbackOfId,
        commitHash: data.commitHash ?? undefined,
      },
    });
  }

  async activate({ deploymentId, projectId, subdomain, data, deploymentCreatedAt }: {
    deploymentId: string;
    projectId: string;
    subdomain: string;
    data: Partial<Pick<Deployment, 'containerPort' | 'servingMethod' | 'buildLog' | 'completedAt'>>;
    deploymentCreatedAt: Date;
  }): Promise<{ deployment: Deployment; endedIncident: DownIncident | null }> {
    const [, , deployment, , health, cleared] = await prisma.$transaction([
      prisma.deployment.updateMany({
        where: { projectId, subdomain, id: { not: deploymentId } },
        data: { subdomain: null },
      }),
      prisma.deployment.updateMany({
        where: { projectId, id: { not: deploymentId } },
        data: { containerPort: null },
      }),
      prisma.deployment.update({
        where: { id: deploymentId },
        data: { ...data, status: 'DEPLOYED', buildStep: null, failureReason: null, subdomain },
      }),
      // A deployment going live (a build, a rollback, a switch to static) is serving again.
      // Filtered so a deploy of a running project leaves its updatedAt alone, and so a
      // stop made during the deploy, or the owner's suspension, is not undone.
      prisma.project.updateMany({
        where: { id: projectId, stoppedAt: { lt: deploymentCreatedAt }, user: { suspendedAt: null } },
        data: { stoppedAt: null },
      }),
      // The Down incident about to be cleared, so the deploy can report the site back up.
      prisma.project.findUnique({ where: { id: projectId }, select: { unhealthySince: true, healthAlertedAt: true } }),
      // It has just passed the readiness gate, so a redeploy clears "Down" at once.
      prisma.project.updateMany({ where: { id: projectId, unhealthySince: { not: null } }, data: { unhealthySince: null, healthReason: null } }),
    ]);
    // Only when this clear matched: a health sweep that ended the incident first reports it itself.
    const since = cleared.count > 0 ? health?.unhealthySince : null;
    return { deployment, endedIncident: since ? { unhealthySince: since, healthAlertedAt: health?.healthAlertedAt ?? null } : null };
  }

  async findWithRetainedImages(projectId: string): Promise<Deployment[]> {
    return prisma.deployment.findMany({
      where: { projectId, status: 'DEPLOYED', imageTag: { not: null } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async update(
    id: string,
    data: Partial<Pick<Deployment, 'status' | 'containerPort' | 'subdomain' | 'buildStep' | 'failureReason' | 'buildLog' | 'commitHash' | 'servingMethod' | 'startedAt' | 'completedAt'>>
  ): Promise<Deployment> {
    return prisma.deployment.update({
      where: { id },
      data: data as Prisma.DeploymentUpdateInput,
    });
  }

  async saveBuildLog(id: string, buildLog: string): Promise<void> {
    await prisma.deployment.updateMany({ where: { id, status: 'BUILDING' }, data: { buildLog } });
  }

  async claimForBuild(id: string, createdAt: Date): Promise<boolean> {
    const { count } = await prisma.deployment.updateMany({
      where: {
        id,
        OR: [{ status: 'QUEUED' }, { status: 'FAILED', project: { deployments: { none: { createdAt: { gt: createdAt } } } } }],
      },
      data: { status: 'BUILDING', buildStep: null, failureReason: null, buildLog: null, completedAt: null, startedAt: new Date() },
    });
    return count > 0;
  }

  async markFailed(id: string, data: Partial<Pick<Deployment, 'failureReason' | 'buildLog' | 'completedAt' | 'imageTag'>>): Promise<boolean> {
    const { count } = await prisma.deployment.updateMany({ where: { id, status: { not: 'DEPLOYED' } }, data: { ...data, status: 'FAILED' } });
    return count > 0;
  }

  async cancelIfQueued(id: string): Promise<boolean> {
    const { count } = await prisma.deployment.updateMany({ where: { id, status: 'QUEUED' }, data: { status: 'CANCELLED', completedAt: new Date() } });
    return count > 0;
  }

  async clearSubdomainForOtherDeployments(
    projectId: string,
    subdomain: string,
    excludeDeploymentId: string
  ): Promise<void> {
    await prisma.deployment.updateMany({
      where: {
        projectId,
        subdomain,
        id: { not: excludeDeploymentId },
      },
      data: { subdomain: null },
    });
  }

  async findActiveContainerPorts(): Promise<number[]> {
    const rows = await prisma.deployment.findMany({
      where: { status: 'DEPLOYED', containerPort: { not: null } },
      select: { containerPort: true },
    });
    return rows.map((r) => r.containerPort as number);
  }

  async clearPortForOtherDeployments(projectId: string, excludeDeploymentId: string): Promise<void> {
    await prisma.deployment.updateMany({
      where: { projectId, id: { not: excludeDeploymentId } },
      data: { containerPort: null },
    });
  }

  async findBuildingDeployment(projectId: string): Promise<Deployment | null> {
    return prisma.deployment.findFirst({ where: { projectId, status: 'BUILDING' } });
  }

  async findQueuedDeploymentForProject(projectId: string): Promise<Deployment | null> {
    return prisma.deployment.findFirst({
      where: { projectId, status: 'QUEUED' },
      orderBy: { createdAt: 'asc' },
    });
  }

  async findAllOrphanedQueuedDeployments(): Promise<Deployment[]> {
    const buildingRows = await prisma.deployment.findMany({
      where: { status: 'BUILDING' },
      select: { projectId: true },
      distinct: ['projectId'],
    });
    const buildingProjectIds = new Set(buildingRows.map((r) => r.projectId));

    const rows = await prisma.deployment.findMany({
      where: { status: 'QUEUED', projectId: { notIn: [...buildingProjectIds] } },
      orderBy: { createdAt: 'asc' },
    });
    const seen = new Set<string>();
    return rows.filter((r) => !seen.has(r.projectId) && seen.add(r.projectId));
  }

  async markBuildingAsFailed(): Promise<string[]> {
    // Prisma 5 has no updateManyAndReturn; the status filter keeps a row that finished in between as it is.
    const ids = (await prisma.deployment.findMany({ where: { status: 'BUILDING' }, select: { id: true } })).map((d) => d.id);
    await prisma.deployment.updateMany({
      where: { id: { in: ids }, status: 'BUILDING' },
      data: {
        status: 'FAILED',
        failureReason: 'The build was interrupted because the build server restarted. Retry the deployment.',
        completedAt: new Date(),
      },
    });
    return ids;
  }

  async findUnfinishedOrLive(): Promise<{ id: string; status: Deployment['status']; project: { slug: string } }[]> {
    return prisma.deployment.findMany({
      where: { OR: [{ status: { in: ['QUEUED', 'BUILDING'] } }, { status: 'DEPLOYED', containerPort: { not: null } }] },
      select: { id: true, status: true, project: { select: { slug: true } } },
    });
  }

  async hasDeployedStatus(projectId: string): Promise<boolean> {
    const count = await prisma.deployment.count({
      where: { projectId, status: 'DEPLOYED' },
    });
    return count > 0;
  }

  async findLastDeployedCommitBefore(projectId: string, before: Date): Promise<string | null> {
    const row = await prisma.deployment.findFirst({
      where: { projectId, status: 'DEPLOYED', commitHash: { not: null }, createdAt: { lt: before } },
      orderBy: { createdAt: 'desc' },
      select: { commitHash: true },
    });
    return row?.commitHash ?? null;
  }

  async lastDeployedLogContains(projectId: string, before: Date, text: string): Promise<boolean> {
    const row = await prisma.deployment.findFirst({
      where: { projectId, status: 'DEPLOYED', createdAt: { lt: before } },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    if (!row) return false;
    // Searched in the database, so the up-to-1 MB log is never read into memory.
    return (await prisma.deployment.count({ where: { id: row.id, buildLog: { contains: text } } })) > 0;
  }

  async findLiveDeployment(subdomain: string): Promise<Deployment | null> {
    return prisma.deployment.findFirst({ where: { subdomain, status: 'DEPLOYED' } });
  }

  async findLiveContainers(): Promise<LiveContainer[]> {
    return prisma.deployment.findMany({
      // Live as the proxy reads it: activate() leaves older deployments DEPLOYED without a subdomain.
      where: { ...LIVE_WHERE, servingMethod: 'CONTAINER', containerPort: { not: null } },
      select: LIVE_CONTAINER_SELECT,
    });
  }

  async clearOldBuildLogs(before: Date, keepLatest: number): Promise<number> {
    // Checked again by each UPDATE, so a row retried or going live meanwhile is skipped.
    const old = {
      buildLog: { not: null },
      status: { in: ['DEPLOYED', 'FAILED', 'CANCELLED'] },
      subdomain: null,
      // Not a rollback target (as findWithRetainedImages defines it); a failed rollback keeps its source's tag.
      NOT: { status: 'DEPLOYED', imageTag: { not: null } },
      // A retry keeps createdAt, so its fresh log is aged by completedAt.
      OR: [{ completedAt: { lt: before } }, { completedAt: null, createdAt: { lt: before } }],
    } satisfies Prisma.DeploymentWhereInput;
    const projects = await prisma.deployment.findMany({ where: old, select: { projectId: true }, distinct: ['projectId'] });
    let cleared = 0;
    for (const { projectId } of projects) {
      const latest = await prisma.deployment.findMany({
        where: { projectId },
        orderBy: { createdAt: 'desc' },
        take: keepLatest,
        select: { id: true },
      });
      const { count } = await prisma.deployment.updateMany({
        where: { ...old, projectId, id: { notIn: latest.map((d) => d.id) } },
        data: { buildLog: null },
      });
      cleared += count;
    }
    return cleared;
  }
}

export const deploymentRepository = new DeploymentRepository();
