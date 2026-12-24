import * as fs from 'fs';
import * as path from 'path';
import { deploymentRepository, type IDeploymentRepository, type DeploymentSummary } from '@/repositories/deployment.repository';
import { projectRepository, type IProjectRepository } from '@/repositories/project.repository';
import { packageRuleRepository, type IPackageRuleRepository } from '@/repositories/package-rule.repository';
import { deploymentQueueAdapter, type IDeploymentQueue } from '@/lib/queue';
import { dockerService, type DockerService } from '@/services/docker';
import { candidateContainerName } from '@/services/docker/docker.service';
import { DEV_PACKAGES_NEEDED, missingPackage, planDevPrune } from '@/services/docker/dev-packages';
import { isSharedImage } from '@/services/docker/one-click-wordpress';
import { PLATFORM_RESOURCE_SLUGS } from '@/lib/reserved-slugs';
import { findLeftoverCandidates } from '@/lib/orphan-containers';
import { gitService, type IGitService, type GitCredentials } from '@/services/git';
import { DJANGO_SETTINGS_FILE, DJANGO_WSGI_FILE, isPublicBuildEnv, WORDPRESS_CONFIG_FILE } from '@/services/docker/dockerfile.templates';
import { startsPrivate } from '@/types/project.types';
import { envVarService, type EnvironmentVariableService } from '@/services/env-var';
import { notificationService, type NotificationService } from '@/services/notification';
import { gitProviderService } from '@/services/git-provider';
import { getRedisConnection, withRedisTimeout } from '@/lib/redis';
import { getConfig } from '@/lib/config';
import { createLogger } from '@/lib/logger';
import { scanPackages } from './package-scanner';
import { failureReason, redact } from './failure-reason';
import { buildLogChannel, type BuildLogMessage } from './build-log';
import { addAnalyticsTag } from './analytics-tag';
import { capBuildLog, loggedChars, MAX_BUILD_LOG_CHARS } from '@/lib/build-log';
import { assertNotStoppedDuringDeploy, assertOwnerMayDeploy } from './deploy-guard';
import { detectFromFiles } from '@/lib/type-detector';
import { NotFoundError, ConflictError, GitReconnectRequiredError, ValidationError } from '@/lib/errors';
import { GIT_SOURCE_LABELS, parseSafeRepoUrl, type GitSource } from '@/lib/git-url';
import { BUILD_LOGS_KEPT, buildLogCutoff } from '@/lib/build-log-retention';
import { repoOverLimit } from './repo-size';
import type { Deployment, Project } from '@prisma/client';

const log = createLogger('deployment-service');

const STATIC_CAPABLE_TYPES = new Set(['STATIC', 'REACT', 'VUE', 'SVELTE', 'NEXTJS']);

/** Successful deployments per project whose images are kept for rollback. */
const RETAINED_IMAGES = 2;

/** How often a running build's log is written for readers who open it mid-build. */
const LOG_FLUSH_INTERVAL_MS = 2_000;

/** Fire-and-forget: the log stream route fills in a lost line from the stored log once a later message's offset shows the gap. */
function publishBuildLog(deploymentId: string, message: BuildLogMessage): void {
  getRedisConnection().publish(buildLogChannel(deploymentId), JSON.stringify(message)).catch(() => {});
}

export class DeploymentService {
  constructor (
    private readonly deploymentRepo: IDeploymentRepository,
    private readonly projectRepo: IProjectRepository,
    private readonly queue: IDeploymentQueue,
    private readonly docker: DockerService,
    private readonly git: IGitService,
    private readonly envVar: EnvironmentVariableService,
    private readonly notifications: Pick<NotificationService, 'deploymentFinished' | 'siteRecovered'> = notificationService,
    private readonly packageRules: Pick<IPackageRuleRepository, 'findAll'> = packageRuleRepository,
  ) { }

  /**
   * Creates a deployment record and enqueues build job (smart-queue with supersede pattern).
   * - Cancels any existing QUEUED deployment for the project (supersede)
   * - If a build is already BUILDING: saves the new deployment as QUEUED in DB only (held back)
   * - Otherwise: creates QUEUED in DB + enqueues in BullMQ immediately
   * Uses a Redis advisory lock to guard against double-click races.
   */
  async createDeployment(projectId: string, userId: string): Promise<{ deployment: Deployment; queued: boolean }> {
    const project = await this.projectRepo.findById(projectId);
    if (!project) {
      throw new NotFoundError('Project');
    }
    if (project.userId !== userId) {
      throw new NotFoundError('Project');
    }
    await assertOwnerMayDeploy(this.projectRepo, projectId);

    return this.enqueueDeployment(projectId);
  }

  /** An admin's redeploy: it lifts an admin stop, but is refused while the owner is suspended. */
  async createAdminDeployment(projectId: string): Promise<{ deployment: Deployment; queued: boolean }> {
    const state = await this.projectRepo.findStopState(projectId);
    if (state?.user.suspendedAt) throw new ConflictError('The owner is suspended. Reinstate them first.');
    return this.enqueueDeployment(projectId);
  }

  /**
   * Trigger a deployment from a verified GitHub webhook. There is no session, so
   * ownership cannot be checked against a userId — the caller (webhook route) has
   * already authenticated the request via the project's HMAC secret. The build
   * path resolves the project owner's OAuth token from project.userId.
   */
  async createDeploymentFromWebhook(projectId: string): Promise<{ deployment: Deployment; queued: boolean }> {
    const project = await this.projectRepo.findById(projectId);
    if (!project) {
      throw new NotFoundError('Project');
    }
    await assertOwnerMayDeploy(this.projectRepo, projectId);
    return this.enqueueDeployment(projectId);
  }

  /** Shared lock / supersede / smart-queue body for both trigger paths. */
  private async enqueueDeployment(
    projectId: string,
    extra: { rollbackOfId?: string; commitHash?: string | null } = {},
  ): Promise<{ deployment: Deployment; queued: boolean }> {
    // Redis advisory lock — prevents race from double-click / concurrent API calls
    const redis = getRedisConnection();
    const lockKey = `deploy:lock:${projectId}`;
    const acquired = await withRedisTimeout(redis.set(lockKey, '1', 'PX', 5000, 'NX')).catch(() => null);
    // acquired === 'OK' → lock acquired
    // acquired === null (from NX) → lock held by another request → conflict
    // acquired === null (from .catch) → Redis down → proceed without lock
    if (acquired !== null && acquired !== 'OK') {
      throw new ConflictError('Another deployment creation is in progress. Please try again.');
    }
    // If NX returned null (either lock held or Redis down), we can't distinguish without a follow-up check.
    // If Redis is down, we proceed without the lock (matches existing risk profile).
    // If the lock is held but Redis returned null without throwing, we also proceed (DB logic is the real guard).

    try {
      // Cancel any existing QUEUED deployment (supersede pattern)
      const existingQueued = await this.deploymentRepo.findQueuedDeploymentForProject(projectId);
      // A worker that claimed it meanwhile has made it BUILDING; it is left alone, and the new one waits behind it below.
      if (existingQueued && (await this.deploymentRepo.cancelIfQueued(existingQueued.id))) {
        await this.removeCancelledJob(existingQueued.id);
      }

      // Check if a build is currently running
      const building = await this.deploymentRepo.findBuildingDeployment(projectId);

      // Create new deployment record
      const deployment = await this.deploymentRepo.create({ projectId, status: 'QUEUED', ...extra });

      // Enqueue immediately only if no active build; otherwise hold in DB
      if (!building) {
        try {
          await withRedisTimeout(this.queue.add({ deploymentId: deployment.id, projectId }));
        } catch (err) {
          const isConnectionError =
            (err as NodeJS.ErrnoException)?.code === 'ECONNREFUSED' ||
            (err as NodeJS.ErrnoException)?.code === 'ETIMEDOUT' ||
            (err as Error)?.message?.includes('ECONNREFUSED') ||
            err instanceof AggregateError;
          if (isConnectionError) {
            log.warn('Queue unavailable (Redis not running?). Deployment created but not queued', {
              deploymentId: deployment.id,
            });
          } else {
            throw err;
          }
        }
      }

      return { deployment, queued: building !== null };
    } finally {
      await withRedisTimeout(redis.del(lockKey)).catch(() => {});
    }
  }

  /**
   * Rolls a project back to an earlier successful deployment: queues a new
   * deployment that re-runs that deployment's retained image (no rebuild)
   * with the project's current environment variables. Goes through the same
   * queue as any deploy, so it supersedes a queued one and waits for a
   * running build.
   */
  async createRollback(
    projectId: string,
    userId: string,
    targetDeploymentId: string,
  ): Promise<{ deployment: Deployment; queued: boolean }> {
    const target = await this.deploymentRepo.findByIdWithProject(targetDeploymentId);
    if (!target || target.project.userId !== userId || target.projectId !== projectId) {
      throw new NotFoundError('Deployment');
    }
    await assertOwnerMayDeploy(this.projectRepo, projectId);
    if (target.status !== 'DEPLOYED' || !target.imageTag) {
      throw new ValidationError('Only a previous successful deployment whose image is still kept can be rolled back to');
    }
    if (target.subdomain) {
      throw new ValidationError('That deployment is already live');
    }
    return this.enqueueDeployment(projectId, { rollbackOfId: target.id, commitHash: target.commitHash });
  }

  /**
   * Commit of the newest successful deployment older than every row of a
   * history page (newest first), so the dashboard can link the page's oldest
   * rows to their code changes. Null for an empty page or when there is none.
   */
  async previousDeployedCommit(projectId: string, page: { createdAt: Date }[]): Promise<string | null> {
    const oldest = page[page.length - 1];
    return oldest ? this.deploymentRepo.findLastDeployedCommitBefore(projectId, oldest.createdAt) : null;
  }

  /**
   * Fetches deployment by id; ensures user owns the project.
   */
  async getById(deploymentId: string, userId: string): Promise<Deployment> {
    const deployment = await this.deploymentRepo.findByIdWithProject(deploymentId);
    if (!deployment) {
      throw new NotFoundError('Deployment');
    }
    if (deployment.project.userId !== userId) {
      throw new NotFoundError('Deployment');
    }
    const { project: _p, ...deploymentOnly } = deployment;
    return deploymentOnly;
  }

  /** Whether the deployment's job is still waiting or running, e.g. queued again after a worker restart. */
  async isRunPending(deploymentId: string): Promise<boolean> {
    return withRedisTimeout(this.queue.isPending(deploymentId));
  }

  /**
   * Cancels a QUEUED deployment: marks it CANCELLED, then removes its job from the queue.
   * Throws if the deployment is not in QUEUED state (already building or terminal).
   */
  async cancelDeployment(deploymentId: string, userId: string): Promise<Deployment> {
    const deployment = await this.deploymentRepo.findByIdWithProject(deploymentId);
    if (!deployment) {
      throw new NotFoundError('Deployment');
    }
    if (deployment.project.userId !== userId) {
      throw new NotFoundError('Deployment');
    }
    // Conditional: a worker may have claimed it since the read above.
    const cancelled = await this.deploymentRepo.cancelIfQueued(deploymentId);
    if (cancelled) await this.removeCancelledJob(deploymentId);
    const current = await this.deploymentRepo.findById(deploymentId);
    if (!current) {
      throw new NotFoundError('Deployment');
    }
    if (!cancelled) {
      throw new ValidationError(
        `Only QUEUED deployments can be cancelled (current status: ${current.status})`
      );
    }
    return current;
  }

  /** Cleanup only: a job left behind cannot build the CANCELLED row, since claimForBuild takes only QUEUED or FAILED ones. */
  private async removeCancelledJob(deploymentId: string): Promise<void> {
    await withRedisTimeout(this.queue.remove(deploymentId)).catch((err) =>
      log.warn('Could not remove a cancelled deployment\'s job', { deploymentId, error: String(err) })
    );
  }

  /**
   * Retries a FAILED deployment: resets the DB record to QUEUED and re-enqueues the job.
   */
  async retryFailedDeployment(deploymentId: string, userId: string): Promise<Deployment> {
    const deployment = await this.deploymentRepo.findByIdWithProject(deploymentId);
    if (!deployment) {
      throw new NotFoundError('Deployment');
    }
    if (deployment.project.userId !== userId) {
      throw new NotFoundError('Deployment');
    }
    if (deployment.status !== 'FAILED') {
      throw new ValidationError(
        `Only FAILED deployments can be retried (current status: ${deployment.status})`
      );
    }
    await assertOwnerMayDeploy(this.projectRepo, deployment.projectId);
    const updated = await this.deploymentRepo.update(deploymentId, {
      status: 'QUEUED',
      buildStep: null,
      failureReason: null,
      buildLog: null,
      completedAt: null,
    });
    // Only enqueue immediately if no build is running; otherwise it will be picked up by the worker
    const building = await this.deploymentRepo.findBuildingDeployment(deployment.projectId);
    if (!building) {
      await this.queue.add({ deploymentId, projectId: deployment.projectId });
    }
    return updated;
  }

  /**
   * Lists deployments for a project.
   */
  async listByProjectId(projectId: string, userId: string, limit = 10): Promise<DeploymentSummary[]> {
    const project = await this.projectRepo.findById(projectId);
    if (!project || project.userId !== userId) {
      throw new NotFoundError('Project');
    }
    return this.deploymentRepo.findByProjectId(projectId, limit);
  }

  /**
   * Marks all BUILDING deployments as FAILED. Called once on worker startup to
   * recover from a previous crash where builds were left in an indeterminate state.
   * Also re-enqueues QUEUED deployments that were held back (their BUILDING job is now gone).
   */
  async recoverStuckDeployments(): Promise<void> {
    const failed = await this.deploymentRepo.markBuildingAsFailed();
    if (failed.length > 0) {
      log.warn('Marked stuck BUILDING deployment(s) as FAILED on startup', { count: failed.length });
    }
    for (const id of failed) {
      // BullMQ re-runs the job once its lock expires, and that run logs again from 0: open log streams start counting over.
      publishBuildLog(id, { at: 0, restart: true });
      void this.notifications.deploymentFinished(id);
    }

    await this.requeueOrphanedDeployments(0);
  }

  /**
   * Queues the next QUEUED deployment of each project with no build running, once its row has
   * gone unchanged for `minWaitMs`, unless its job is still waiting or running. The worker also
   * runs this every minute, so a deploy whose job could not be queued at the time still starts.
   */
  async requeueOrphanedDeployments(minWaitMs: number): Promise<void> {
    const cutoff = Date.now() - minWaitMs;
    const orphaned = await this.deploymentRepo.findAllOrphanedQueuedDeployments();
    // updatedAt is no earlier than when the row became QUEUED (later writes such as activate()'s
    // updateMany bump it), so the wait can run longer than minWaitMs but never shorter. Not
    // createdAt: a retried row keeps its old one.
    for (const dep of orphaned.filter((d) => d.updatedAt.getTime() <= cutoff)) {
      try {
        // Read again just before queueing: a row whose job has since run and failed would be claimed again.
        if ((await this.deploymentRepo.findById(dep.id))?.status !== 'QUEUED') continue;
        if (await withRedisTimeout(this.queue.add({ deploymentId: dep.id, projectId: dep.projectId }))) {
          log.info('Queued a deployment that was waiting without a job', { deploymentId: dep.id });
        }
      } catch (err) {
        log.error('Failed to queue a waiting deployment', { deploymentId: dep.id, error: String(err) });
      }
    }
  }

  /**
   * Settles `-next-` candidate containers a deploy left behind (the worker
   * stopped mid-deploy). Run at worker start, after recoverStuckDeployments:
   * the candidate of a deployment still QUEUED or BUILDING is kept, that of a
   * live one already serves the site and is promoted, any other is removed.
   */
  async settleLeftoverCandidates(): Promise<void> {
    // Containers first: a deploy that starts after this read cannot have its candidate in the list.
    const containers = await this.docker.listLabelledContainers();
    const owners = await this.deploymentRepo.findUnfinishedOrLive();
    const keep = new Set(owners.map((d) => candidateContainerName(d.project.slug, d.id)));
    for (const c of findLeftoverCandidates(containers, keep)) {
      log.info('Removing leftover candidate container', { container: c.name });
      await this.docker.stopAndRemoveContainer(c.name);
    }
    // Keyed by the container's own slug label too: another project's slug may itself end in `-next-<id8>`.
    const labelled = new Set(containers.map((c) => `${c.slug}/${c.name}`));
    for (const d of owners) {
      const candidate = candidateContainerName(d.project.slug, d.id);
      if (d.status !== 'DEPLOYED' || !labelled.has(`${d.project.slug}/${candidate}`)) continue;
      log.info('Promoting the live candidate container', { container: candidate });
      // One failed rename must not leave every later live candidate unpromoted.
      await this.docker.promoteContainer(d.project.slug, candidate).catch((err) =>
        log.warn('Promoting the live candidate container failed', { container: candidate, error: String(err) }),
      );
    }
  }

  /**
   * Enqueues the next held-back QUEUED deployment for a project after the current build finishes.
   * Called by the worker after each completed or failed job.
   */
  async enqueueNextForProject(projectId: string): Promise<void> {
    const next = await this.deploymentRepo.findQueuedDeploymentForProject(projectId);
    if (!next) return;
    const stillBuilding = await this.deploymentRepo.findBuildingDeployment(projectId);
    if (stillBuilding) return; // defensive guard
    log.info('Enqueuing held deployment', { deploymentId: next.id, projectId });
    try {
      await this.queue.add({ deploymentId: next.id, projectId });
    } catch (err) {
      log.error('Failed to enqueue held deployment', { deploymentId: next.id, error: String(err) });
    }
  }

  /**
   * Process job: clone/pull repo, build image, run container or extract static files.
   * Called by worker. Uses clone-once strategy: first deploy clones, subsequent deploys pull latest.
   * Returns a summary of the completed deployment for the worker to log.
   */
  async buildAndDeploy(deploymentId: string, signal?: AbortSignal): Promise<{
    slug: string;
    servingMethod: 'STATIC_FILES' | 'CONTAINER';
    containerPort: number | null;
    commitHash: string;
    projectType: string;
  } | null> {
    // The worker's BULLMQ_JOB_TIMEOUT_MS runs from about here.
    const jobStartedAt = Date.now();
    const deployment = await this.deploymentRepo.findByIdWithProject(deploymentId);
    if (!deployment) {
      log.warn('Deployment not found (stale or deleted job)', { deploymentId });
      return null;
    }
    // BullMQ can run a job again (a stalled job, a lost lock); only one run may build a deployment, never a live or cancelled one.
    if (!(await this.deploymentRepo.claimForBuild(deploymentId, deployment.createdAt))) {
      log.warn('Deployment already building, live, cancelled or superseded; skipping this run', { deploymentId });
      return null;
    }
    const { project } = deployment;
    const isOneClick = project.source === 'TEMPLATE';
    if (!project.githubUrl && !isOneClick) {
      await this.deploymentRepo.update(deploymentId, { status: 'FAILED', failureReason: 'The project has no repository to build from.' });
      publishBuildLog(deploymentId, { at: 0, done: true });
      void this.notifications.deploymentFinished(deploymentId);
      return null;
    }
    // A project created before its slug was reserved: its container name is a platform
    // resource's (e.g. the edge `dropdeploy-caddy`). Fail before any container work.
    if (PLATFORM_RESOURCE_SLUGS.includes(project.slug)) {
      const reason = `The slug "${project.slug}" is reserved for the platform's own Docker resources. ` +
        'Ask an admin to rename the project\'s slug, then redeploy.';
      const failedLog = `✗ ${reason}\n`;
      await this.deploymentRepo.update(deploymentId, {
        status: 'FAILED',
        buildLog: failedLog,
        failureReason: reason,
        completedAt: new Date(),
      });
      publishBuildLog(deploymentId, { at: loggedChars(failedLog), done: true });
      void this.notifications.deploymentFinished(deploymentId);
      log.warn('Refused to deploy a project with a platform slug', { deploymentId, slug: project.slug });
      return null;
    }

    let buildLog = '';
    let logChanged = false;
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    let flushing: Promise<void> = Promise.resolve();

    // The next write is scheduled only after the last one ends, so writes never overlap.
    const flushLater = (): void => {
      flushTimer = setTimeout(() => {
        if (!logChanged) return flushLater();
        logChanged = false;
        flushing = this.deploymentRepo.saveBuildLog(deploymentId, buildLog)
          .catch(() => {}) // Non-fatal: log flush failure shouldn't abort the build
          .then(() => { if (flushTimer) flushLater(); });
      }, LOG_FLUSH_INTERVAL_MS);
    };
    /** Ends the periodic writes once the one in flight lands, so none can overwrite the final log. */
    const stopFlushing = async (): Promise<void> => {
      clearTimeout(flushTimer);
      flushTimer = undefined;
      await flushing;
    };

    const onLog = (line: string): void => {
      publishBuildLog(deploymentId, { at: loggedChars(buildLog), text: line });
      buildLog += line;
      // Cut well under the cap, so a noisy build is not copied again on every line.
      if (buildLog.length > MAX_BUILD_LOG_CHARS) buildLog = capBuildLog(buildLog, MAX_BUILD_LOG_CHARS * 0.75);
      logChanged = true;
    };
    /** Tells log streams the build ended, and where its final log ends. */
    const endLog = (): void => publishBuildLog(deploymentId, { at: loggedChars(buildLog), done: true });

    const addMarker = (text: string): void => {
      onLog(`▶ ${text}\n`);
    };

    // An image tag this run created; removed again if the deploy fails, since
    // only successful deployments are rollback targets (and pruned).
    let createdTag: string | null = null;
    // The candidate container whose switch to live failed: removed once the deployment is marked failed.
    let unswitchedCandidate: string | null = null;
    // Redacted from the failure reason and from the app's startup output in the log.
    let envValues: string[] = [];
    // Set by a slim build: its Dockerfile and .dockerignore stay until the end, so a rebuild reuses them.
    let deferredCleanDir: string | null = null;

    flushLater();
    try {
      // Fails a deploy queued before a stop or suspension without cloning or building anything.
      await assertNotStoppedDuringDeploy(this.projectRepo, project.id, deployment.createdAt);
      await this.deploymentRepo.update(deploymentId, { buildStep: deployment.rollbackOfId || isOneClick ? 'STARTING' : 'CLONING' });

      let imageName: string;
      let commitHash: string;
      let runtimeEnv: Record<string, string>;
      // Set when dev packages were left out: rebuilds with them if the app turns out to need one while running.
      let keepDevPackages: { commands: Map<string, string>; dependencies: Set<string>; rebuild: () => Promise<string> } | null = null;
      // Set when the image keeps dev packages because the app needs one; logs DEV_PACKAGES_NEEDED once it is up.
      let devPackagesNeeded = false;

      if (deployment.rollbackOfId) {
        // Rollback: re-run an earlier deployment's retained image with the
        // project's current runtime env vars. No clone, no scan, no build.
        const source = await this.deploymentRepo.findById(deployment.rollbackOfId);
        if (!source || source.projectId !== project.id || !source.imageTag) {
          throw new Error('The deployment to roll back to no longer has an image. Redeploy from source instead.');
        }
        addMarker(`Rolling back to deployment ${source.id}${source.commitHash ? ` (${source.commitHash.slice(0, 7)})` : ''}...`);
        imageName = source.imageTag;
        commitHash = source.commitHash ?? '';
        ({ runtimeEnv } = await this.resolveEnv(project.id, project.type));
        envValues = Object.values(runtimeEnv);
        // Same image, so this deployment is itself a valid rollback target.
        await this.deploymentRepo.update(deploymentId, { commitHash: source.commitHash, imageTag: source.imageTag });
      } else if (isOneClick) {
        // A one-click site runs the shared image: nothing to clone, scan or build.
        if (project.type !== 'WORDPRESS') throw new ValidationError('A one-click site can only run WordPress.');
        addMarker('Preparing WordPress...');
        imageName = await this.docker.ensureSharedWordPressImage(onLog, signal);
        commitHash = '';
        ({ runtimeEnv } = await this.resolveEnv(project.id, project.type));
        envValues = Object.values(runtimeEnv);
        // Never createdTag: a failed deploy must not remove an image other sites run.
        await this.deploymentRepo.update(deploymentId, { imageTag: imageName });
      } else {
        addMarker('Cloning...');
        const cleanUrl = project.githubUrl!;
        const token = await gitProviderService.getTokenForDeployment(project.userId, project.source);
        const credentials = token ? gitCredentialsFor(cleanUrl, project.source, token) : undefined;

        const { MAX_REPO_SIZE_MB, MAX_REPO_FILES } = getConfig();
        // Measures the clone while git writes it, .git included (pack plus
        // checkout, hence twice the size cap), and stops git once it passes.
        const cloneDir = this.git.getWorkDir(project.slug);
        const cloneLimit = { maxMb: 2 * MAX_REPO_SIZE_MB, maxFiles: MAX_REPO_FILES, withGit: true };
        // A kept clone already past the limit (its .git grew on every redeploy
        // before each deploy pruned it) is cloned afresh rather than failed.
        if (await repoOverLimit(cloneDir, cloneLimit)) await fs.promises.rm(cloneDir, { recursive: true, force: true });
        const cloneTooBig = new AbortController();
        let cloneOversized: string | null = null;
        let measuring = false;
        const watchdog = setInterval(() => {
          if (measuring) return;
          measuring = true;
          repoOverLimit(cloneDir, cloneLimit)
            .then((reason) => {
              if (reason && !cloneOversized) {
                cloneOversized = reason;
                cloneTooBig.abort();
              }
            })
            .catch((err) => log.warn('Failed to measure the clone', { slug: project.slug, error: String(err) }))
            .finally(() => { measuring = false; });
        }, 2_000);

        let workDir: string;
        let builtCommit: string;
        try {
          ({ workDir, commitHash: builtCommit } = await this.git.ensureRepo(
            cleanUrl,
            project.slug,
            project.branch,
            credentials,
            signal ? AbortSignal.any([signal, cloneTooBig.signal]) : cloneTooBig.signal,
          ));
        } catch (err) {
          if (cloneOversized) {
            await fs.promises.rm(cloneDir, { recursive: true, force: true });
            onLog(`✗ ${cloneOversized}\n`);
            throw new ValidationError(cloneOversized);
          }
          const msg = String(err);
          // Git's own words for refused credentials. Other 'unable to access' errors (DNS, timeouts, TLS)
          // are not the token's fault; git's own line says why.
          const credentialsRefused =
            /Authentication failed|Invalid username|could not read Username|fatal: unable to access .*returned error: 401/.test(msg);
          // The provider accepts the account but will not show it this repository, so reconnecting would not help.
          const accessDenied = /repository not found|repository '[^']*' not found|fatal: unable to access .*returned error: 403/i.test(msg);
          const label = GIT_SOURCE_LABELS[project.source as GitSource];
          if (credentialsRefused && token) {
            throw new GitReconnectRequiredError(project.source as GitSource, { pointToSettings: true });
          }
          if (accessDenied && token) {
            throw new Error(`The repository was not found, or your connected ${label} account cannot read it. If it belongs to an organization, an owner may need to approve the app.`);
          }
          if (credentialsRefused || accessDenied) {
            throw new Error(`Git authentication failed for ${label}. If the repository is private, connect ${label} in account Settings → Git Connections.`);
          }
          throw err;
        } finally {
          clearInterval(watchdog);
        }
        await this.deploymentRepo.update(deploymentId, { commitHash: builtCommit });

        const oversized = await repoOverLimit(workDir, { maxMb: MAX_REPO_SIZE_MB, maxFiles: MAX_REPO_FILES });
        if (oversized) {
          // The clone would otherwise stay on disk until the project is deleted.
          await fs.promises.rm(workDir, { recursive: true, force: true });
          onLog(`✗ ${oversized}\n`);
          throw new ValidationError(oversized);
        }

        // Auto-correct project type from repo contents on first deploy
        const detected = await detectFromFiles(workDir).catch(() => null);
        if (detected && detected.confidence === 'high' && detected.type !== project.type) {
          const hasDeployed = await this.deploymentRepo.hasDeployedStatus(project.id);
          if (!hasDeployed) {
            log.info('Auto-correcting project type', { from: project.type, to: detected.type, hint: detected.hint });
            await this.projectRepo.update(project.id, {
              type: detected.type,
              ...(startsPrivate(detected.type) && { isPrivate: true }),
            });
            addMarker(`Detected framework: ${detected.type} (${detected.hint})`);
            // Use corrected type for the remainder of this build
            (project as typeof project & { type: typeof detected.type }).type = detected.type;
          } else {
            log.info('Detected type differs from stored type', { stored: project.type, detected: detected.type, hint: detected.hint });
          }
        }

        await this.deploymentRepo.update(deploymentId, { buildStep: 'SCANNING' });
        addMarker('Scanning packages...');
        const { BLOCKED_PACKAGES, ALLOWED_PACKAGES } = getConfig();
        // The admin Packages page's entries. Any DB error fails the build, except a missing
        // table (code live before db:push): that must not stop every tenant's build.
        const rules = await this.packageRules.findAll().catch((err: { code?: string }) => {
          if (err?.code !== 'P2021') throw err;
          log.warn('package_rules table missing (run db:push); scanning without admin package entries');
          return [];
        });
        const { blocked } = await scanPackages(workDir, { blocked: BLOCKED_PACKAGES, allowed: ALLOWED_PACKAGES, rules });
        if (blocked.length > 0) {
          onLog(`✗ Blocked package(s) detected: ${blocked.join(', ')}\n`);
          onLog(`  Deployment rejected. Remove the offending package(s) and redeploy.\n`);
          onLog(`  The list holds known-malicious packages, plus torrent clients and crypto miners,\n`);
          onLog(`  which the Acceptable Use Policy does not allow.\n`);
          onLog(`  Packages are matched by name. If this is a legitimate package (some are listed\n`);
          onLog(`  because an old version was compromised), ask a platform admin to allow it.\n`);
          throw new Error(`Blocked package(s) detected: ${blocked.join(', ')}`);
        }
        onLog(`✓ Package scan passed.\n`);

        const { buildArgs, runtimeEnv: builtRuntimeEnv } = await this.resolveEnv(project.id, project.type);
        envValues = [...Object.values(buildArgs), ...Object.values(builtRuntimeEnv)];

        await this.deploymentRepo.update(deploymentId, { buildStep: 'BUILDING_IMAGE' });
        addMarker('Building image...');
        const secretValues = Object.values(builtRuntimeEnv);
        // Only a Next.js server build copies node_modules into its image; the static export does not.
        const slimmable = project.type === 'NEXTJS' && !project.useStaticHosting && getConfig().SLIM_NEXT_IMAGES;
        devPackagesNeeded = slimmable && await this.deploymentRepo.lastDeployedLogContains(project.id, deployment.createdAt, DEV_PACKAGES_NEEDED);
        if (devPackagesNeeded) onLog('Kept dev packages: the last deploy needed one while running.\n');
        const slim = slimmable && !devPackagesNeeded ? await planDevPrune(workDir, { ...buildArgs, ...builtRuntimeEnv }) : null;
        if (slim) onLog(`${slim.message}\n`);
        const buildTagged = async (pruneDev: string[] | null): Promise<string> => {
          const builtImage = await this.docker.buildImage(project, workDir, buildArgs, secretValues, onLog, signal, { pruneDev });
          // Clean up build artifacts from work directory; a slim build's go at the end, after any rebuild.
          if (pruneDev) deferredCleanDir = workDir;
          else await this.cleanBuildArtifacts(workDir);
          const { MAX_IMAGE_SIZE_MB } = getConfig();
          const imageBytes = await this.docker.imageSize(builtImage);
          if (imageBytes > MAX_IMAGE_SIZE_MB * 1024 * 1024) {
            // By tag, not ID: an unchanged build is the live deployment's image, which keeps its own tag.
            await this.docker.removeImage(builtImage);
            const reason = `The built image is ${Math.ceil(imageBytes / (1024 * 1024))} MB, over the ${MAX_IMAGE_SIZE_MB} MB limit. ` +
              'If the app really needs a bigger image, ask an admin.';
            onLog(`✗ ${reason}\n`);
            throw new ValidationError(reason);
          }
          // Keep this exact image addressable after :latest moves on.
          createdTag = await this.docker.tagForDeployment(builtImage, project.slug, deploymentId);
          await this.deploymentRepo.update(deploymentId, { imageTag: createdTag });
          return builtImage;
        };
        imageName = await buildTagged(slim?.prune ? slim.devDeps : null);
        commitHash = builtCommit;
        runtimeEnv = builtRuntimeEnv;
        if (slim?.prune) keepDevPackages = { commands: slim.commands, dependencies: slim.dependencies, rebuild: () => buildTagged(null) };
      }

      // A timeout that fired after the image build: publish or start nothing.
      signal?.throwIfAborted();
      const isStaticDeploy = STATIC_CAPABLE_TYPES.has(project.type) && project.useStaticHosting;

      if (isStaticDeploy) {
        await assertNotStoppedDuringDeploy(this.projectRepo, project.id, deployment.createdAt);
        await this.deploymentRepo.update(deploymentId, { buildStep: 'EXTRACTING' });
        addMarker('Extracting static files...');
        await this.publishStaticFiles(imageName, project, deploymentId, onLog, signal);

        await stopFlushing();
        await this.goLive(project, {
          deploymentId,
          projectId: project.id,
          subdomain: project.slug,
          data: { buildLog, containerPort: null, servingMethod: 'STATIC_FILES', completedAt: new Date() },
          deploymentCreatedAt: deployment.createdAt,
        });
        // A project that switched from a container to static hosting.
        await this.docker.retireLiveContainer(project.slug);
        await this.pruneRetainedImages(project.id);

        endLog();
        void this.notifications.deploymentFinished(deploymentId);
        log.info('Static deployment live — served from filesystem', { slug: project.slug });
        return { slug: project.slug, servingMethod: 'STATIC_FILES', containerPort: null, commitHash, projectType: project.type };

      } else {
        await this.deploymentRepo.update(deploymentId, { buildStep: 'STARTING' });
        addMarker('Starting container...');

        // Zero-downtime: the new container starts next to the live one, which
        // keeps serving until the new one is listening. If it never gets
        // there, it is removed and the live one is left untouched.
        const candidate = candidateContainerName(project.slug, deploymentId);
        let startupOutput = '';
        const startCandidate = async (image: string): Promise<number> => {
          const activePorts = await this.deploymentRepo.findActiveContainerPorts();
          const port = await this.docker.startContainer({
            imageName: image,
            projectType: project.type,
            slug: project.slug,
            containerName: candidate,
            envVars: runtimeEnv,
            excludePorts: activePorts,
            signal,
          });
          try {
            // An abort after the candidate started ends the wait at once, and this catch removes the candidate.
            await this.docker.waitUntilReady(candidate, port, getConfig().CONTAINER_READY_TIMEOUT_MS, signal);
            return port;
          } catch (err) {
            // A longer tail than the error's, only to find a missing package above a long stack trace.
            if (keepDevPackages) startupOutput = (await this.docker.getContainerLogs(candidate, 200).catch(() => null)) ?? '';
            await this.docker.stopAndRemoveContainer(candidate);
            // Holds the app's own output, which can print its env vars.
            onLog(`✗ ${redact(err instanceof Error ? err.message : String(err), envValues)}\n`);
            throw err;
          }
        };
        let containerPort: number;
        try {
          containerPort = await startCandidate(imageName);
        } catch (err) {
          // Only a crash naming a package the prune removed, or a dev command, is retried; any other failure ends the deploy as before.
          const missing = keepDevPackages && !signal?.aborted
            ? missingPackage(`${err instanceof Error ? err.message : String(err)}\n${startupOutput}`, keepDevPackages.commands, keepDevPackages.dependencies)
            : null;
          // A rebuild (mostly cached) and a second start must fit in what is left of the job.
          const { BULLMQ_JOB_TIMEOUT_MS, CONTAINER_READY_TIMEOUT_MS } = getConfig();
          const timeLeft = BULLMQ_JOB_TIMEOUT_MS - (Date.now() - jobStartedAt) >= 2 * CONTAINER_READY_TIMEOUT_MS + 60_000;
          if (missing && !timeLeft) onLog(`The app could not load ${missing}, which is not under dependencies, and too little time is left to rebuild with dev packages.\n`);
          if (!missing || !keepDevPackages || !timeLeft) {
            onLog('  The previous deployment is still live.\n');
            throw err;
          }
          onLog(`The app could not load ${missing}, which is not under dependencies, so the dev packages left out may hold it. Rebuilding with dev packages kept (list it under dependencies to keep the image small).\n`);
          devPackagesNeeded = true;
          try {
            await this.deploymentRepo.update(deploymentId, { buildStep: 'BUILDING_IMAGE' });
            addMarker('Building image...');
            imageName = await keepDevPackages.rebuild();
            await this.deploymentRepo.update(deploymentId, { buildStep: 'STARTING' });
            addMarker('Starting container...');
            containerPort = await startCandidate(imageName);
          } catch (retryErr) {
            // The slim image lost its tags to the rebuild, and nothing else would remove it.
            await this.docker.removeSupersededImages(project.slug);
            onLog('  The previous deployment is still live.\n');
            throw retryErr;
          }
        }
        // A stop that arrived during the build wins: this container must not go live and undo it.
        try {
          await assertNotStoppedDuringDeploy(this.projectRepo, project.id, deployment.createdAt);
        } catch (err) {
          await this.docker.stopAndRemoveContainer(candidate);
          onLog(`✗ ${(err as Error).message}\n`);
          throw err;
        }
        if (devPackagesNeeded) onLog(`${DEV_PACKAGES_NEEDED}\n`);
        addMarker('App is listening — switching traffic...');
        await stopFlushing();

        // Traffic moves here, atomically: the proxy reads the live port from
        // this row, cached for at most PROXY_CACHE_TTL_MS, which the old
        // container's grace period in retireLiveContainer outlasts.
        try {
          await this.goLive(project, {
            deploymentId,
            projectId: project.id,
            subdomain: project.slug,
            data: { buildLog, containerPort, servingMethod: 'CONTAINER', completedAt: new Date() },
            deploymentCreatedAt: deployment.createdAt,
          });
        } catch (err) {
          // The switch committed and only its reply was lost: the candidate serves the site, so promote it.
          const live = await this.deploymentRepo.findById(deploymentId).then((d) => d?.status === 'DEPLOYED', () => false);
          if (!live) {
            unswitchedCandidate = candidate;
            throw err;
          }
          log.warn('Going live reported an error, but the deployment is live', { deploymentId, error: String(err) });
        }
        await this.docker.promoteContainer(project.slug, candidate);
        // The previous build's image lost its tag to this one and its
        // container is gone; nothing else will ever remove it.
        await this.docker.removeSupersededImages(project.slug);
        await this.pruneRetainedImages(project.id);

        endLog();
        void this.notifications.deploymentFinished(deploymentId);
        log.info('Deployment live — routed via in-app proxy', { slug: project.slug, containerPort });
        return { slug: project.slug, servingMethod: 'CONTAINER', containerPort, commitHash, projectType: project.type };
      }
    } catch (err) {
      await stopFlushing();
      // buildStep is kept: it records where the build stopped (admin analytics groups failures by it).
      const markedFailed = await this.deploymentRepo.markFailed(deploymentId, {
        failureReason: signal?.aborted
          ? `Stopped after ${Math.round(getConfig().BULLMQ_JOB_TIMEOUT_MS / 60_000)} minutes, the longest a build may run.`
          : failureReason(err instanceof Error ? err.message : String(err), envValues),
        buildLog,
        completedAt: new Date(),
        ...(createdTag ? { imageTag: null } : {}),
      });
      // Kept only when this run failed after going live, or that cannot be read back: the tag and the
      // candidate then serve the live deployment (worker start promotes the candidate). A missing row
      // (the project was deleted mid-deploy) serves nothing.
      const live = !markedFailed && (await this.deploymentRepo.findById(deploymentId).then((d) => d?.status === 'DEPLOYED', () => true));
      // The candidate first: its image cannot go while it still runs.
      if (unswitchedCandidate && !live) await this.docker.stopAndRemoveContainer(unswitchedCandidate);
      if (createdTag && !live) await this.docker.removeImage(createdTag);
      endLog();
      void this.notifications.deploymentFinished(deploymentId);
      throw err;
    } finally {
      void stopFlushing();
      if (deferredCleanDir) await this.cleanBuildArtifacts(deferredCleanDir);
    }
  }
  /**
   * The project's env vars, split into build args (the framework's public,
   * client-inlined prefixes — NEXT_PUBLIC_, VITE_, …) and runtime env.
   */
  private async resolveEnv(
    projectId: string,
    projectType: string,
  ): Promise<{ buildArgs: Record<string, string>; runtimeEnv: Record<string, string> }> {
    const allEnvVars = await this.envVar.resolveForDeployment(projectId);
    const buildArgs: Record<string, string> = {};
    const runtimeEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(allEnvVars)) {
      if (isPublicBuildEnv(projectType, key)) {
        buildArgs[key] = value;
      } else {
        runtimeEnv[key] = value;
      }
    }
    return { buildArgs, runtimeEnv };
  }

  /**
   * Publishes a static build without a window where the site is missing or
   * half-written: extract next to the live directory, then swap it in with two
   * renames. Slugs contain no dots, so the staging names cannot collide with
   * another project's directory.
   */
  private async publishStaticFiles(
    imageName: string, project: Project, deploymentId: string, onLog: (line: string) => void, signal?: AbortSignal,
  ): Promise<void> {
    const live = path.join(getConfig().STATIC_SERVE_DIR, project.slug);
    const staged = `${live}.next-${deploymentId}`;
    const retired = `${live}.old-${deploymentId}`;
    await fs.promises.rm(staged, { recursive: true, force: true });
    try {
      await this.docker.extractStaticFiles(imageName, staged, signal);
    } catch (err) {
      await fs.promises.rm(staged, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
    const tagged = await addAnalyticsTag(staged, project);
    if (tagged) onLog(tagged);
    const hadLive = await fs.promises.stat(live).then(() => true, () => false);
    if (hadLive) await fs.promises.rename(live, retired);
    await fs.promises.rename(staged, live);
    if (hadLive) await fs.promises.rm(retired, { recursive: true, force: true }).catch(() => {});
  }

  /** Clears build logs older than BUILD_LOG_RETENTION_DAYS (see the repository for what is always kept). */
  async clearOldBuildLogs(): Promise<number> {
    return this.deploymentRepo.clearOldBuildLogs(buildLogCutoff(), BUILD_LOGS_KEPT);
  }

  /** Every deployment goes live here: activate() clears Down, so a site back up after a redeploy is reported here too. */
  private async goLive(project: Project, args: Parameters<IDeploymentRepository['activate']>[0]): Promise<void> {
    const { endedIncident } = await this.deploymentRepo.activate(args);
    // Not awaited, and it never rejects: the hooks cannot slow or fail the deploy.
    if (endedIncident) void this.notifications.siteRecovered(project, endedIncident);
  }

  /**
   * Keeps the images of the most recent RETAINED_IMAGES successful
   * deployments (the rollback targets) and removes older ones, clearing their
   * imageTag so the dashboard stops offering them.
   */
  private async pruneRetainedImages(projectId: string): Promise<void> {
    const deployments = await this.deploymentRepo.findWithRetainedImages(projectId);
    // A shared image is one tag on every deployment, so each of those counts on its own.
    const keyOf = (d: (typeof deployments)[number]): string => (isSharedImage(d.imageTag!) ? d.id : d.imageTag!);
    const keep = new Set<string>();
    for (const d of deployments) {
      if (keep.size >= RETAINED_IMAGES) break;
      keep.add(keyOf(d));
    }
    for (const d of deployments) {
      if (keep.has(keyOf(d))) continue;
      // Other sites run a shared image: only this deployment's claim on it goes.
      if (!isSharedImage(d.imageTag!)) await this.docker.removeImage(d.imageTag!);
      await this.deploymentRepo.update(d.id, { imageTag: null });
    }
  }

  /**
   * Remove generated Dockerfile and any .env files from the work directory
   * after Docker build to prevent secrets lingering on disk.
   */
  private async cleanBuildArtifacts(workDir: string): Promise<void> {
    const filesToClean = ['Dockerfile', '.dockerignore', WORDPRESS_CONFIG_FILE, DJANGO_SETTINGS_FILE, DJANGO_WSGI_FILE];
    for (const file of filesToClean) {
      try {
        // A tenant's clone: untraced, or Turbopack walks every repo in projects/.
        await fs.promises.unlink(path.join(/*turbopackIgnore: true*/ workDir, file));
      } catch {
        // File may not exist — that's fine
      }
    }

    // Remove any .env* files that the repo might contain
    try {
      const entries = await fs.promises.readdir(workDir);
      for (const entry of entries) {
        if (entry.startsWith('.env')) {
          await fs.promises.unlink(path.join(workDir, entry));
        }
      }
    } catch {
      log.warn('Failed to clean .env files from workDir', { workDir });
    }
  }
}

/**
 * HTTPS credentials for the provider's token: GitHub expects the user
 * `x-access-token`, GitLab `oauth2`. The token is NEVER stored — git receives
 * it as a request header for this one clone/fetch (see GitService).
 *
 * Re-validates the URL against the host allowlist first (defense in depth):
 * even if a malformed URL reached the DB, a credential is never offered to a
 * non-allowlisted host or a dangerous git transport.
 */
function gitCredentialsFor(repoUrl: string, source: string, token: string): GitCredentials {
  parseSafeRepoUrl(repoUrl);
  return { username: source === 'GITHUB' ? 'x-access-token' : 'oauth2', token };
}

export const deploymentService = new DeploymentService(
  deploymentRepository,
  projectRepository,
  deploymentQueueAdapter,
  dockerService,
  gitService,
  envVarService,
);

