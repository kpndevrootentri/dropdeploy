import { randomUUID } from 'crypto';
import { Queue } from 'bullmq';
import { getRedisConnection } from '@/lib/redis';
import type { DeploymentJob } from '@/types/deployment.types';

const QUEUE_NAME = 'deployments';

let deploymentQueue: Queue<DeploymentJob> | null = null;

/**
 * Returns the deployment queue instance (BullMQ).
 * Use in API routes or server context only.
 */
export function getDeploymentQueue(): Queue<DeploymentJob> {
  if (!deploymentQueue) {
    deploymentQueue = new Queue<DeploymentJob>(QUEUE_NAME, {
      connection: getRedisConnection(),
      defaultJobOptions: {
        // One attempt: a failed build almost always fails the same way again,
        // and each retry is another full, resource-heavy build (a timed-out
        // one would burn 3x the timeout). Users retry explicitly instead.
        attempts: 1,
        removeOnComplete: { count: 100 },
        // The Deployment row keeps the redacted reason and log; BullMQ's copy is raw build output.
        removeOnFail: { count: 100 },
      },
    });
  }
  return deploymentQueue as Queue<DeploymentJob>;
}

export interface IDeploymentQueue {
  /**
   * Queue a deployment's job, with the deploymentId as its jobId. Does nothing while a job of
   * that deployment is waiting or running. A finished one (a retried deployment's earlier
   * attempt) is removed first, since BullMQ ignores an add whose jobId it still holds.
   * Returns whether it queued a job.
   */
  add(job: DeploymentJob): Promise<boolean>;
  /**
   * Remove a waiting job by deploymentId. Resolves silently if the job is not found, or if a
   * worker already holds it: the row's claim (claimForBuild) then decides whether it builds.
   */
  remove(deploymentId: string): Promise<void>;
  /** Whether a job of the deployment is waiting or running, so a worker may still build it. */
  isPending(deploymentId: string): Promise<boolean>;
}

export const deploymentQueueAdapter: IDeploymentQueue = {
  async add(job: DeploymentJob): Promise<boolean> {
    const queue = getDeploymentQueue();
    const state = await queue.getJobState(job.deploymentId);
    if (state === 'completed' || state === 'failed') await queue.remove(job.deploymentId);
    else if (state !== 'unknown') return false; // waiting or running: BullMQ would ignore the add
    await queue.add('deploy', job, { jobId: job.deploymentId });
    return true;
  },
  async remove(deploymentId: string): Promise<void> {
    // Queue.remove returns 0 for a job a worker has locked, where job.remove() would throw.
    await getDeploymentQueue().remove(deploymentId);
  },
  async isPending(deploymentId: string): Promise<boolean> {
    const state = await getDeploymentQueue().getJobState(deploymentId);
    return state !== 'completed' && state !== 'failed' && state !== 'unknown';
  },
};

export const NOTIFICATION_QUEUE = 'notifications';

/** One delivery to one hook. Holds neither the hook's URL nor its secret: the worker reads them from the DB. */
export interface NotificationJob {
  hookId: string;
  event: string;
  payload: Record<string, unknown>;
}

let notificationQueue: Queue<NotificationJob> | null = null;

export function getNotificationQueue(): Queue<NotificationJob> {
  if (!notificationQueue) {
    notificationQueue = new Queue<NotificationJob>(NOTIFICATION_QUEUE, {
      connection: getRedisConnection(),
      defaultJobOptions: {
        // Retries after 30s, 1m, 2m and 4m, then the delivery is dropped.
        attempts: 5,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: { count: 500 },
        removeOnFail: { count: 500 },
      },
    });
  }
  return notificationQueue;
}

export interface INotificationQueue {
  add(job: NotificationJob): Promise<void>;
}

export const notificationQueueAdapter: INotificationQueue = {
  async add(job: NotificationJob): Promise<void> {
    // A UUID, not BullMQ's counter: receivers dedupe on it, and the counter restarts with Redis.
    await getNotificationQueue().add(job.event, job, { jobId: randomUUID() });
  },
};
