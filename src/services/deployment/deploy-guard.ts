import type { IProjectRepository } from '@/repositories/project.repository';
import { ForbiddenError } from '@/lib/errors';

/**
 * Refuses an owner's deploy, push deploy, retry, rollback or upload while an
 * admin has the site stopped or the owner is suspended; otherwise any of them
 * would bring a taken-down site straight back. An admin's redeploy skips it.
 */
export async function assertOwnerMayDeploy(
  projects: Pick<IProjectRepository, 'findStopState'>,
  projectId: string,
): Promise<void> {
  const state = await projects.findStopState(projectId);
  if (state?.user.suspendedAt) throw new ForbiddenError('This account is suspended.');
  if (state?.stoppedAt) throw new ForbiddenError('An admin stopped this site. Ask an admin to restart it.');
}

/**
 * Refuses to put a new version live when an admin stopped the site after this
 * deployment was created, or the owner is suspended. An older stop is one an
 * admin's redeploy is meant to lift, so it does not count.
 */
export async function assertNotStoppedDuringDeploy(
  projects: Pick<IProjectRepository, 'findStopState'>,
  projectId: string,
  deploymentCreatedAt: Date,
): Promise<void> {
  const state = await projects.findStopState(projectId);
  if (state?.user.suspendedAt) throw new ForbiddenError('This account is suspended.');
  if (state?.stoppedAt && state.stoppedAt > deploymentCreatedAt) {
    throw new ForbiddenError('An admin stopped this site during the deploy.');
  }
}
