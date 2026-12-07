type Handler = (...args: unknown[]) => void;
/** The BullMQ Queue and Worker the module starts, with their event handlers. */
const mockQueues: { handlers: Record<string, Handler>; errorHandlerAtAdd?: boolean }[] = [];
const mockWorkers: { handlers: Record<string, Handler> }[] = [];
jest.mock('bullmq', () => {
  class Emitter {
    handlers: Record<string, Handler> = {};
    on(event: string, handler: Handler) { this.handlers[event] = handler; return this; }
  }
  return {
    isNotConnectionError: jest.requireActual('bullmq').isNotConnectionError,
    Queue: class extends Emitter {
      errorHandlerAtAdd?: boolean;
      constructor() { super(); mockQueues.push(this); }
      async add() { this.errorHandlerAtAdd = 'error' in this.handlers; }
    },
    Worker: class extends Emitter {
      constructor() { super(); mockWorkers.push(this); }
    },
  };
});
const mockLogError = jest.fn();
jest.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: (...args: unknown[]) => mockLogError(...args) }),
}));
jest.mock('@/lib/load-env', () => ({}));
jest.mock('@/lib/redis', () => ({ getRedisConnection: () => ({}) }));
jest.mock('@/lib/config', () => ({ getConfig: () => ({ CUSTOM_DOMAINS_ENABLED: true }) }));
jest.mock('@/services/domain', () => ({ domainService: {} }));
jest.mock('@/repositories/domain.repository', () => ({ domainRepository: {} }));

beforeAll(async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/workers/domain.worker');
  await new Promise((resolve) => setImmediate(resolve));
});

describe("the domain worker logs BullMQ's errors with the project's logger", () => {
  it('from its Worker', () => {
    mockWorkers[0].handlers.error(new Error('could not renew lock for job 7'));
    expect(mockLogError).toHaveBeenCalledWith('Domain worker error', { error: 'could not renew lock for job 7' });
  });

  it("leaving the Worker's Redis connection errors to the Queue's listener, so an outage is logged once", () => {
    mockLogError.mockClear();
    mockWorkers[0].handlers.error(new Error('connect ECONNREFUSED'));
    expect(mockLogError).not.toHaveBeenCalled();
  });

  it('from its Queue, listening before the repeatable job is added so a startup wait on Redis is covered too', () => {
    expect(mockQueues[0].errorHandlerAtAdd).toBe(true);
    mockQueues[0].handlers.error(new Error('connect ECONNREFUSED'));
    expect(mockLogError).toHaveBeenCalledWith('Domain queue error', { error: 'connect ECONNREFUSED' });
  });
});
