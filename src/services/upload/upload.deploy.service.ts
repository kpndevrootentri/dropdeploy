import * as fs from 'fs';
import * as path from 'path';
import { deploymentRepository, type IDeploymentRepository } from '@/repositories/deployment.repository';
import { projectRepository, type IProjectRepository } from '@/repositories/project.repository';
import { extractZipToDir, writeSingleHtmlToDir } from './upload.service';
import { getConfig } from '@/lib/config';
import { clearProxyCache } from '@/lib/proxy-cache';
import { getDeployedProjectUrl } from '@/lib/project-url';
import { failureReason } from '@/services/deployment/failure-reason';
import { assertOwnerMayDeploy } from '@/services/deployment/deploy-guard';
import { addAnalyticsTag } from '@/services/deployment/analytics-tag';
import { notificationService, type NotificationService } from '@/services/notification';
import { NotFoundError, ValidationError } from '@/lib/errors';
import type { Deployment, Project } from '@prisma/client';
import type { UploadFileType } from '@/lib/upload-utils';

/** Uploaded files kept per project, counting the live one. Older ones can no longer be rolled back to. */
export const KEPT_UPLOADS = 5;

export interface DeployUploadResult {
  deployment: Deployment;
  url: string;
}

export interface IUploadDeployService {
  deploy(buffer: Buffer, fileType: UploadFileType, project: Project, rollbackOfId?: string): Promise<DeployUploadResult>;
  rollback(project: Project, targetDeploymentId: string): Promise<DeployUploadResult>;
}

export class UploadDeployService implements IUploadDeployService {
  constructor(
    private readonly deployRepo: IDeploymentRepository,
    private readonly projectRepo: Pick<IProjectRepository, 'findStopState'>,
    private readonly notifications: Pick<NotificationService, 'deploymentFinished'> = notificationService,
  ) {}

  async deploy(
    buffer: Buffer,
    fileType: UploadFileType,
    project: Project,
    rollbackOfId?: string,
  ): Promise<DeployUploadResult> {
    await assertOwnerMayDeploy(this.projectRepo, project.id);
    const { STATIC_SERVE_DIR } = getConfig();
    const destDir = path.join(STATIC_SERVE_DIR, project.slug);

    const deployment = await this.deployRepo.create({ projectId: project.id, status: 'BUILDING', rollbackOfId });

    let tagged = null as string | null;
    // Tagged while staged, before the swap, so a concurrent upload's files never mix in.
    const tag = async (staged: string) => { tagged = await addAnalyticsTag(staged, project); };
    try {
      if (fileType === 'zip') {
        await extractZipToDir(buffer, destDir, tag);
      } else {
        await writeSingleHtmlToDir(buffer, destDir, tag);
      }
    } catch (extractErr) {
      // The log is shown to owners and batch mentors too, so it gets the same text, without server paths.
      const reason = failureReason(extractErr instanceof Error ? extractErr.message : 'Extraction failed');
      await this.deployRepo.update(deployment.id, {
        status: 'FAILED',
        completedAt: new Date(),
        buildLog: reason,
        failureReason: reason,
      });
      void this.notifications.deploymentFinished(deployment.id);
      throw extractErr;
    }

    const subdomain = project.slug;
    await this.deployRepo.clearSubdomainForOtherDeployments(project.id, subdomain, deployment.id);
    const updatedDeployment = await this.deployRepo.update(deployment.id, {
      status: 'DEPLOYED',
      servingMethod: 'STATIC_FILES',
      subdomain,
      startedAt: new Date(),
      completedAt: new Date(),
      buildLog: `Uploaded and extracted successfully.${tagged ? `\n${tagged.trimEnd()}` : ''}`,
    });
    clearProxyCache(); // a first upload must not keep answering "not found"
    void this.notifications.deploymentFinished(deployment.id);

    await this.keepUpload(project, deployment.id, fileType, buffer);

    return { deployment: updatedDeployment, url: getDeployedProjectUrl(subdomain) };
  }

  /** Publishes an earlier successful upload again, from its kept file. */
  async rollback(project: Project, targetDeploymentId: string): Promise<DeployUploadResult> {
    const target = await this.deployRepo.findById(targetDeploymentId);
    if (!target || target.projectId !== project.id) throw new NotFoundError('Deployment');
    if (target.status !== 'DEPLOYED') {
      throw new ValidationError('Only a previous successful upload can be rolled back to');
    }
    if (target.subdomain) throw new ValidationError('That deployment is already live');

    for (const fileType of ['zip', 'html'] as const) {
      const buffer = await fs.promises
        .readFile(/*turbopackIgnore: true*/ keptFilePath(project.slug, target.id, fileType))
        .catch(() => null);
      if (buffer) return this.deploy(buffer, fileType, project, target.id);
    }
    throw new ValidationError(`That upload is no longer kept — only the last ${KEPT_UPLOADS} are`);
  }

  /**
   * Saves this upload for rollback and removes files of deployments older than
   * the last KEPT_UPLOADS. Best effort: the site is already live, so a failure
   * here only costs the rollback to this one version.
   */
  private async keepUpload(project: Project, deploymentId: string, fileType: UploadFileType, buffer: Buffer): Promise<void> {
    try {
      const file = keptFilePath(project.slug, deploymentId, fileType);
      const dir = path.dirname(file);
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(file, buffer);

      const recent = new Set(
        (await this.deployRepo.findByProjectId(project.id, KEPT_UPLOADS)).map((d) => d.id),
      );
      const stale = (await fs.promises.readdir(dir)).filter((name) => !recent.has(path.parse(name).name));
      await Promise.all(stale.map((name) => fs.promises.rm(path.join(dir, name), { force: true })));
    } catch (err) {
      console.error(`[upload] could not keep upload ${deploymentId} for rollback:`, err);
    }
  }
}

/** `<UPLOADS_DIR>/<slug>/<deploymentId>.<zip|html>`. Keyed by slug so project deletion removes it. */
function keptFilePath(slug: string, deploymentId: string, fileType: UploadFileType): string {
  // The ignore comments stop Turbopack from tracing the whole checkout for these
  // runtime paths; it follows symlinks there, and a broken one fails the build.
  return path.join(/*turbopackIgnore: true*/ getConfig().UPLOADS_DIR, slug, `${deploymentId}.${fileType}`);
}

export const uploadDeployService = new UploadDeployService(deploymentRepository, projectRepository);
