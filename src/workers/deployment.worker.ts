/**
 * BullMQ worker for deployment jobs (PRD §5.4, §5.5).
 * Run with: npm run worker
 * Requires REDIS_* and DATABASE_URL. Docker build/deploy logic is stubbed.
 */

import '@/lib/load-env';
import { Worker, isNotConnectionError, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { getRedisConnection } from '@/lib/redis';
import { getConfig } from '@/lib/config';
import { createLogger } from '@/lib/logger';
import { deploymentService } from '@/services/deployment';
import { containerHealthService, diskAlertService, DISK_CHECK_INTERVAL_MS, HEALTH_SWEEP_INTERVAL_MS } from '@/services/health';
import type { DeploymentJob } from '@/types/deployment.types';
import { DOCKER_OPS_QUEUE, type DockerOpRequest, type DockerOpResult } from '@/lib/docker-ops';
import { processDockerOp } from './docker-ops.processor';
import { NOTIFICATION_QUEUE, type NotificationJob } from '@/lib/queue';
import { notificationService } from '@/services/notification';
import { adminToolsService } from '@/services/admin/admin-tools.service';
import { siteStatsService } from '@/services/analytics/site-stats.service';

const log = createLogger('worker');

const QUEUE_NAME = 'deployments';
const HEARTBEAT_KEY = 'worker:health';
const HEARTBEAT_INTERVAL_MS = 30_000;
const HEARTBEAT_TTL_S = 90;
const RETENTION_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** How long a QUEUED deployment's row goes unchanged before the minute check queues its job again, if it has none. */
const REQUEUE_AFTER_MS = 60_000;
/** How long a timed-out job keeps its worker slot while its aborted build stops: a minute, for the steps that do not watch the abort (promotion, cleanup, the static file copy). */
const BUILD_STOP_GRACE_MS = 60_000;

/**
 * Waits for the aborted build to settle, for at most the grace period: a step that ignores the abort must not hold the slot for ever.
 * True only when the build succeeded anyway (the timeout came after its last abort check); false when it failed or is still running.
 */
async function buildSucceededDuringGrace(build: Promise<unknown>, deploymentId: string): Promise<boolean> {
  const graceMs = BUILD_STOP_GRACE_MS;
  let graceHandle: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<'running'>((resolve) => { graceHandle = setTimeout(resolve, graceMs, 'running'); });
  const outcome = await Promise.race([build.then(() => 'succeeded' as const, () => 'failed' as const), expired]);
  clearTimeout(graceHandle);
  if (outcome === 'running') log.warn('Timed-out build still running after the grace period; freeing its worker slot', { deploymentId, graceMs });
  return outcome === 'succeeded';
}

async function processJob(job: Job<DeploymentJob>): Promise<void> {
  const { deploymentId, projectId } = job.data;
  const timeoutMs = getConfig().BULLMQ_JOB_TIMEOUT_MS;
  log.info('Processing deployment', { deploymentId, projectId, timeoutMs });

  // Rejecting alone would free the worker slot while the clone or Docker build
  // kept running in the background; aborting actually stops them.
  const controller = new AbortController();
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(() => {
      controller.abort();
      reject(new Error(`Job timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  const build = deploymentService.buildAndDeploy(deploymentId, controller.signal);
  // Once the build has really ended (a timed-out run stops waiting for it after the grace period), so its row has left BUILDING.
  // Not in the 'completed'/'failed' handlers: neither fires for a run whose lock BullMQ lost.
  void build.catch(() => null).then(() => deploymentService.enqueueNextForProject(projectId)).catch((err) =>
    log.error('enqueueNextForProject error after a build', { projectId, error: String(err) })
  );

  try {
    const result = await Promise.race([build, timeoutPromise]).catch(async (error: unknown) => {
      // Keeps the worker slot until the aborted build has stopped, so no more builds run at once than BULLMQ_CONCURRENCY.
      // BullMQ renews the job's lock while this runs, so the wait cannot get the job marked stalled.
      if (controller.signal.aborted && (await buildSucceededDuringGrace(build, deploymentId))) return build;
      throw error;
    });
    if (result) {
      let details: Record<string, unknown>;
      if (result.servingMethod === 'STATIC_FILES') {
        const serving = result.projectType === 'NEXTJS' ? 'static-export' : 'static-files';
        details = { slug: result.slug, type: result.projectType, serving, commit: result.commitHash };
      } else {
        details = { slug: result.slug, type: result.projectType, serving: 'container', port: result.containerPort, commit: result.commitHash };
      }
      log.info('Deployment completed', { deploymentId, ...details });
    } else {
      log.info('Deployment completed (no-op)', { deploymentId });
    }
  } catch (error) {
    log.error('Deployment failed', { deploymentId, error: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    if (timeoutHandle !== null) clearTimeout(timeoutHandle);
  }
}

function startHeartbeat(redis: Redis): ReturnType<typeof setInterval> {
  const startedAt = new Date().toISOString();
  const pid = process.pid;

  const write = (): void => {
    const value = JSON.stringify({ pid, startedAt, timestamp: new Date().toISOString() });
    redis.set(HEARTBEAT_KEY, value, 'EX', HEARTBEAT_TTL_S).catch((err) => {
      log.warn('Heartbeat write failed', { error: String(err) });
    });
  };

  write();
  return setInterval(write, HEARTBEAT_INTERVAL_MS);
}

function clearOldBuildLogs(): void {
  deploymentService.clearOldBuildLogs()
    .then((cleared) => log.info('Cleared old build logs', { cleared }))
    .catch((err) => log.error('Clearing old build logs failed', { error: String(err) }));
}

function pruneProxyHits(): void {
  adminToolsService.pruneOldProxyHits()
    .then((deleted) => log.info('Pruned old proxy hits', { deleted }))
    .catch((err) => log.error('Pruning old proxy hits failed', { error: String(err) }));
}

function runRetention(): void {
  clearOldBuildLogs();
  // Totals first: the prune deletes the hits they are counted from.
  siteStatsService.runDaily()
    .then((result) => log.info('Rolled up daily site totals', result))
    .catch((err) => log.error('Rolling up daily site totals failed', { error: String(err) }))
    .finally(pruneProxyHits);
}

let requeueRunning = false;
/** One run at a time: while Redis is down each queueing waits for its timeout, so a run can outlast a tick. */
function requeueOrphanedDeployments(): void {
  if (requeueRunning) return;
  requeueRunning = true;
  deploymentService.requeueOrphanedDeployments(REQUEUE_AFTER_MS)
    .catch((err) => log.error('Queueing waiting deployments failed', { error: String(err) }))
    .finally(() => { requeueRunning = false; });
}

function checkDisk(): void {
  diskAlertService.check().catch((err) => log.error('Disk check failed', { error: String(err) }));
}

async function main(): Promise<void> {
  await deploymentService.recoverStuckDeployments();
  // After recovery, so a build it just failed no longer protects its candidate. A Docker error must not stop the worker.
  await deploymentService.settleLeftoverCandidates().catch((err) =>
    log.error('Settling leftover candidate containers failed', { error: String(err) }),
  );

  const redis = getRedisConnection();

  const worker = new Worker<DeploymentJob>(
    QUEUE_NAME,
    processJob,
    {
      connection: getRedisConnection(),
      concurrency: getConfig().BULLMQ_CONCURRENCY,
    }
  );

  // Docker operations requested by the web app, which has no socket access of
  // its own (see src/lib/docker-ops.ts). Separate from the build queue so a
  // terminal command never waits behind a 15-minute build.
  const dockerOpsWorker = new Worker<DockerOpRequest, DockerOpResult>(
    DOCKER_OPS_QUEUE,
    processDockerOp,
    { connection: getRedisConnection(), concurrency: 10 },
  );
  dockerOpsWorker.on('failed', (job, err) => {
    log.warn('Docker operation job failed', { op: job?.data?.op, error: err?.message });
  });

  // Notification hooks: all outbound HTTP to owner-chosen URLs happens here, never in the web process.
  const notificationWorker = new Worker<NotificationJob>(
    NOTIFICATION_QUEUE,
    (job) => notificationService.deliver(job),
    { connection: getRedisConnection(), concurrency: 5 },
  );
  notificationWorker.on('failed', (job, err) => {
    log.warn('Notification delivery failed', { hookId: job?.data?.hookId, event: job?.data?.event, attempt: job?.attemptsMade, error: err?.message });
  });

  worker.on('completed', (job) => {
    log.info('Job completed', { jobId: job.id, projectId: job.data.projectId });
  });

  worker.on('failed', (job, err) => {
    log.error('Job failed', { jobId: job?.id, error: err?.message });
  });

  // e.g. "Missing lock" when a run whose lock was lost finishes; without a listener it goes to console.error.
  worker.on('error', (err) => {
    log.error('Deployment worker error', { error: err.message });
  });
  // The listener above already logs Redis connection errors once; these two log only the rest.
  dockerOpsWorker.on('error', (err) => {
    if (isNotConnectionError(err)) log.error('Docker operations worker error', { error: err.message });
  });
  notificationWorker.on('error', (err) => {
    if (isNotConnectionError(err)) log.error('Notification worker error', { error: err.message });
  });

  const heartbeatTimer = startHeartbeat(redis);
  const healthTimer = setInterval(() => {
    containerHealthService.sweep().catch((err) => log.error('Health sweep failed', { error: String(err) }));
    requeueOrphanedDeployments();
  }, HEALTH_SWEEP_INTERVAL_MS);
  // Once at startup, then daily; one worker process runs it (instances: 1).
  runRetention();
  const retentionTimer = setInterval(runRetention, RETENTION_INTERVAL_MS);
  checkDisk();
  const diskTimer = setInterval(checkDisk, DISK_CHECK_INTERVAL_MS);

  const shutdown = async (): Promise<void> => {
    log.info('Shutting down...');
    clearInterval(heartbeatTimer);
    clearInterval(healthTimer);
    clearInterval(retentionTimer);
    clearInterval(diskTimer);
    await redis.del(HEARTBEAT_KEY).catch(() => {});
    await Promise.all([worker.close(), dockerOpsWorker.close(), notificationWorker.close()]);
    process.exit(0);
  };

  process.on('SIGTERM', () => { void shutdown(); });
  process.on('SIGINT', () => { void shutdown(); });

  log.info('Deployment worker started');
}

main().catch((err) => {
  // Intentional console.error: logger may not be initialized yet at this point
  // eslint-disable-next-line no-console
  console.error('[worker] Startup failed:', err);
  process.exit(1);
});
