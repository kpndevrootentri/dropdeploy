import type { ProjectType, SourceType } from '@prisma/client';

export interface RedeployCandidate {
  id: string;
  name: string;
  slug: string;
  type: ProjectType;
  source: SourceType;
  githubUrl: string | null;
  userId: string;
  ownerEmail: string;
  /** Whether one of its deployments is live, which need not be the latest; false if none ever went live. */
  live: boolean;
  /** When an admin stopped the live container, or null while it runs. */
  stoppedAt: Date | null;
  /** When the owner was suspended, or null; an admin redeploy is refused while it is set. */
  ownerSuspendedAt: Date | null;
}

export interface RedeployFilters {
  type?: ProjectType;
  source?: SourceType;
  /** The projects the admin saw in the preview; a confirmed run never reaches beyond them. */
  projectIds?: string[];
}

export interface RedeploySkip {
  project: RedeployCandidate;
  reason: string;
}

/** Why a project cannot be rebuilt from source, or null when it can. */
export function unbuildableReason(project: Pick<RedeployCandidate, 'source' | 'githubUrl'>): string | null {
  // The worker marks a deploy with no repository FAILED; an upload is redeployed by uploading again.
  if (project.source === 'UPLOAD') return 'Upload — nothing to pull; the owner uploads a new version';
  // Restarts from the newest shared image: how one-click sites pick up a new template.
  if (project.source === 'TEMPLATE') return null;
  if (!project.githubUrl) return 'No repository URL';
  return null;
}

/**
 * Splits the projects that match the filters into those "redeploy all" will
 * rebuild and those it will leave alone, with the reason. Pure, so the rules
 * are testable without a database or a queue.
 */
export function planRedeployAll(
  projects: RedeployCandidate[],
  activeProjectIds: Set<string>,
  filters: RedeployFilters,
): { eligible: RedeployCandidate[]; skipped: RedeploySkip[] } {
  const eligible: RedeployCandidate[] = [];
  const skipped: RedeploySkip[] = [];
  for (const project of projects) {
    if (filters.type && project.type !== filters.type) continue;
    if (filters.source && project.source !== filters.source) continue;
    if (filters.projectIds && !filters.projectIds.includes(project.id)) continue;
    const reason =
      unbuildableReason(project)
      ?? (!project.live ? 'Never went live'
      : project.ownerSuspendedAt ? 'Owner suspended'
      // A deploy going live starts the container, undoing the stop.
      : project.stoppedAt ? 'Stopped by an admin; restart it first'
      // A new deploy would cancel a queued one (supersede) or wait behind a running one.
      : activeProjectIds.has(project.id) ? 'A deploy is already queued or building'
      : null);
    if (reason) skipped.push({ project, reason });
    else eligible.push(project);
  }
  return { eligible, skipped };
}
