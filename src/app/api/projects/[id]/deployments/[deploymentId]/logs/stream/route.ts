import { NextRequest } from 'next/server';
import { getSession } from '@/lib/get-session';
import { deploymentService } from '@/services/deployment';
import { buildLogChannel, type BuildLogMessage } from '@/services/deployment/build-log';
import { logAfter, loggedChars } from '@/lib/build-log';
import { createRedisConnection } from '@/lib/redis';
import { getConfig } from '@/lib/config';
import { createLogger } from '@/lib/logger';

const TERMINAL_STATUSES = new Set(['DEPLOYED', 'FAILED', 'CANCELLED']);
const RECHECK_MS = 30_000;
/** How often a stream that is missing lines re-reads the stored log, which a build saves every 2s. */
const CATCH_UP_MS = 1_000;
const log = createLogger('log-stream');

/**
 * GET /api/projects/:id/deployments/:deploymentId/logs/stream
 * SSE endpoint for streaming build logs in real-time.
 * - For terminal deployments: sends existing log then closes.
 * - For active deployments: sends the stored log, then every later line exactly once (from Redis
 *   pub/sub, or the stored log for lines logged before the subscription), until the build ends,
 *   the client leaves, or the build job timeout passes.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; deploymentId: string }> }
): Promise<Response> {
  try {
    const session = await getSession(req);
    const { deploymentId } = await params;

    const deployment = await deploymentService.getById(deploymentId, session.userId);

    const encoder = new TextEncoder();

    const sendEvent = (type: string, data: unknown): Uint8Array => {
      return encoder.encode(`data: ${JSON.stringify({ type, ...( typeof data === 'object' && data !== null ? data : { value: data }) })}\n\n`);
    };

    if (TERMINAL_STATUSES.has(deployment.status)) {
      // Deployment is done — send full log and close immediately
      const stream = new ReadableStream({
        start(controller) {
          if (deployment.buildLog) {
            controller.enqueue(sendEvent('existing', { log: deployment.buildLog }));
          }
          controller.enqueue(sendEvent('done', {}));
          controller.close();
        },
      });

      return new Response(stream, {
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        },
      });
    }

    // Deployment is active — subscribe to Redis for live lines
    const redisChannel = buildLogChannel(deploymentId);

    const stream = new ReadableStream({
      start(controller) {
        // Send any partial log already stored
        if (deployment.buildLog) {
          controller.enqueue(sendEvent('existing', { log: deployment.buildLog }));
        }

        const subscriber = createRedisConnection();
        let closed = false;
        let timer: ReturnType<typeof setTimeout> | undefined;

        // Safe to call more than once: abort, error, timeout and done can all race.
        const cleanup = (): void => {
          if (closed) return;
          closed = true;
          clearTimeout(timer);
          req.signal.removeEventListener('abort', cleanup);
          // Not quit(): while Redis is unreachable it queues behind a pending subscribe and never closes.
          subscriber.disconnect();
          try { controller.close(); } catch { /* already closed */ }
        };

        const finish = (): void => {
          if (closed) return;
          try { controller.enqueue(sendEvent('done', {})); } catch { /* reader gone */ }
          cleanup();
        };

        const fail = (error: unknown): void => {
          if (closed) return;
          log.warn('Build log stream ended on error', { deploymentId, error: error instanceof Error ? error.message : String(error) });
          cleanup();
        };

        const send = (type: string, data: unknown): void => {
          try { controller.enqueue(sendEvent(type, data)); } catch { cleanup(); }
        };

        // No build runs longer than the job timeout, which counts from the build's start, not
        // from this stream. A QUEUED row is re-read every RECHECK_MS, since a cancel or supersede
        // ends it without a done message. A running build gets RECHECK_MS past the timeout, so the
        // worker's own timeout handling sends one before this backstop closes the stream.
        const timeoutMs = getConfig().BULLMQ_JOB_TIMEOUT_MS;
        const msLeft = (row: typeof deployment): number =>
          row.status === 'QUEUED' ? RECHECK_MS : (row.startedAt?.getTime() ?? 0) + timeoutMs + RECHECK_MS - Date.now();
        const arm = (ms: number): void => {
          if (closed) return;
          clearTimeout(timer);
          timer = setTimeout(() => {
            (async () => {
              const latest = await deploymentService.getById(deploymentId, session.userId);
              if (TERMINAL_STATUSES.has(latest.status)) {
                // A row a worker restart failed waits, like a queued one, while its job waits for a worker to re-run it.
                if (interrupted && (await deploymentService.isRunPending(deploymentId))) return arm(RECHECK_MS);
                // In order, so the rest of the final log goes out after any catch-up and before done.
                // A row a worker restart failed, and no re-run claimed, still holds the log the client has.
                return inOrder(async () => { if (!interrupted) sendStored(latest.buildLog); finish(); });
              }
              const left = msLeft(latest);
              if (left > 0) arm(left); else cleanup();
            })().catch(fail);
          }, ms);
        };

        // The client has the output up to this offset (see loggedChars), with nothing missing or repeated.
        let sent = loggedChars(deployment.buildLog ?? '');
        /** A worker restart cut the build short, and no message from a re-run of its job has come yet. */
        let interrupted = false;
        /** Sends the part of a stored log the client does not have yet, one line per event: the CLI reads each event as one line. */
        const sendStored = (stored: string | null): void => {
          for (const text of logAfter(stored ?? '', sent).split(/(?<=\n)/)) if (text) send('line', { text });
          sent = Math.max(sent, loggedChars(stored ?? ''));
        };
        // Lines logged before the subscription but after the build last saved its log reach the
        // stored log within seconds: re-read it until it holds them, or the build has ended.
        const catchUp = async (to: number): Promise<void> => {
          for (;;) {
            const row = await deploymentService.getById(deploymentId, session.userId);
            if (loggedChars(row.buildLog ?? '') >= to || TERMINAL_STATUSES.has(row.status)) return sendStored(row.buildLog);
            await new Promise((resolve) => setTimeout(resolve, CATCH_UP_MS));
            if (closed) return;
          }
        };
        const onMessage = async (raw: string): Promise<void> => {
          const message = JSON.parse(raw) as BuildLogMessage;
          if ('restart' in message) {
            // The re-run's output follows what the client has; once the job is no longer pending, the re-check ends the stream.
            sent = 0;
            interrupted = true;
            return arm(RECHECK_MS);
          }
          interrupted = false;
          if (message.at > sent) await catchUp(message.at);
          if (closed) return;
          if ('done' in message) return finish();
          if (message.at + message.text.length <= sent) return;
          send('line', { text: message.text.slice(Math.max(0, sent - message.at)) });
          sent = message.at + message.text.length;
        };

        // Steps run one at a time, in arrival order, so lines go out in order behind any catch-up.
        let steps: Promise<void> = Promise.resolve();
        const inOrder = (step: () => Promise<void>): void => {
          steps = steps.then(() => (closed ? undefined : step())).catch(fail);
        };

        arm(msLeft(deployment));
        req.signal.addEventListener('abort', cleanup);
        if (req.signal.aborted) return cleanup();

        // Re-read after subscribing: a build that ended before the subscription ends here, with
        // its final log; one still running sends every later line on the channel.
        inOrder(async () => {
          await subscriber.subscribe(redisChannel);
          const current = await deploymentService.getById(deploymentId, session.userId);
          sendStored(current.buildLog);
          if (TERMINAL_STATUSES.has(current.status)) finish();
        });
        subscriber.on('message', (channel, message) => {
          if (channel === redisChannel) inOrder(() => onMessage(message));
        });
        subscriber.on('error', fail);
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    });
  } catch {
    return new Response('Unauthorized', { status: 401 });
  }
}
