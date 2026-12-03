import { EventEmitter } from 'events';

const mockConfig = { BULLMQ_JOB_TIMEOUT_MS: 60_000 };
/** The route's re-check interval for a queued row, and its grace past the job timeout. */
const RECHECK_MS = 30_000;
/** How often the route re-reads the stored log while it is missing lines. */
const CATCH_UP_MS = 1_000;
jest.mock('@/lib/config', () => ({ getConfig: () => mockConfig }));
const mockLogWarn = jest.fn();
jest.mock('@/lib/logger', () => ({ createLogger: () => ({ warn: (...args: unknown[]) => mockLogWarn(...args) }) }));
jest.mock('@/lib/get-session', () => ({ getSession: async () => ({ userId: 'u1' }) }));
const mockGetById = jest.fn();
const mockIsRunPending = jest.fn();
jest.mock('@/services/deployment', () => ({
  deploymentService: {
    getById: (...args: unknown[]) => mockGetById(...args),
    isRunPending: (...args: unknown[]) => mockIsRunPending(...args),
  },
}));

class FakeSubscriber extends EventEmitter {
  subscribe = jest.fn(async (): Promise<number> => 1);
  disconnect = jest.fn();
}
let mockSubscriber: FakeSubscriber;
const mockCreateRedis = jest.fn(() => mockSubscriber);
jest.mock('@/lib/redis', () => ({ createRedisConnection: () => mockCreateRedis() }));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/projects/[id]/deployments/[deploymentId]/logs/stream/route';

const open = (signal?: AbortSignal): Promise<Response> => GET(
  new NextRequest('http://localhost/api/projects/p1/deployments/d1/logs/stream', { signal }),
  { params: Promise.resolve({ id: 'p1', deploymentId: 'd1' }) },
);
type Event = { type: string; log?: string; text?: string };
const events = (body: string): Event[] => body.split('\n\n').filter(Boolean).map((chunk) => JSON.parse(chunk.slice('data: '.length)) as Event);
const eventTypes = (body: string): string[] => events(body).map((event) => event.type);
/** The log a client builds from the stream, as the dashboard does: 'existing' replaces it, each 'line' is appended. */
const clientLog = (body: string): string =>
  events(body).reduce((log, event) => (event.type === 'existing' ? event.log ?? '' : log + (event.text ?? '')), '');
const line = (at: number, text: string): string => JSON.stringify({ at, text });
const done = (at: number): string => JSON.stringify({ at, done: true });
const restart = JSON.stringify({ at: 0, restart: true });
/** Lets the stream's start() finish subscribing and re-reading the row. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const building = { status: 'BUILDING', buildLog: 'step 1\n', startedAt: new Date() };

describe('GET /api/projects/[id]/deployments/[deploymentId]/logs/stream', () => {
  beforeEach(() => {
    mockSubscriber = new FakeSubscriber();
    mockCreateRedis.mockClear();
    mockGetById.mockReset();
    mockIsRunPending.mockReset();
    mockLogWarn.mockClear();
  });
  afterEach(() => jest.useRealTimers());

  it('sends the stored log and done for a finished deployment without opening Redis', async () => {
    mockGetById.mockResolvedValue({ status: 'DEPLOYED', buildLog: 'all done\n' });
    const res = await open();
    expect(eventTypes(await res.text())).toEqual(['existing', 'done']);
    expect(mockCreateRedis).not.toHaveBeenCalled();
  });

  it('sends the rest of the final log and done when the build finished between the first read and the subscription', async () => {
    mockGetById.mockResolvedValueOnce(building).mockResolvedValueOnce({ status: 'FAILED', buildLog: 'step 1\nboom\n' });
    const res = await open();
    const body = await res.text();
    expect(eventTypes(body)).toEqual(['existing', 'line', 'done']);
    expect(clientLog(body)).toBe('step 1\nboom\n');
    // The row is re-read only once the subscription is in place.
    expect(mockSubscriber.subscribe).toHaveBeenCalledWith('build:d1');
    expect(mockSubscriber.subscribe.mock.invocationCallOrder[0]).toBeLessThan(mockGetById.mock.invocationCallOrder[1]);
    expect(mockSubscriber.disconnect).toHaveBeenCalledTimes(1);
  });

  it('sends stored lines the client lacks one line per event, as the CLI reads them', async () => {
    mockGetById.mockResolvedValueOnce(building).mockResolvedValueOnce({ status: 'DEPLOYED', buildLog: 'step 1\n▶ Scanning\n▶ Building image\npartial' });
    const body = await (await open()).text();
    expect(events(body).filter((event) => event.type === 'line').map((event) => event.text)).toEqual(['▶ Scanning\n', '▶ Building image\n', 'partial']);
  });

  it('streams live lines, ends on done and cleans up once however many end signals follow', async () => {
    mockGetById.mockResolvedValue(building);
    const client = new AbortController();
    const res = await open(client.signal);
    const body = res.text();
    await settle();

    mockSubscriber.emit('message', 'build:d1', line(7, 'line 2\n'));
    mockSubscriber.emit('message', 'build:other', line(7, 'not ours\n'));
    mockSubscriber.emit('message', 'build:d1', done(14));
    await settle();
    mockSubscriber.emit('message', 'build:d1', line(14, 'late line\n'));
    mockSubscriber.emit('error', new Error('connection reset'));
    client.abort();

    const text = await body;
    expect(eventTypes(text)).toEqual(['existing', 'line', 'done']);
    expect(clientLog(text)).toBe('step 1\nline 2\n');
    expect(mockSubscriber.disconnect).toHaveBeenCalledTimes(1);
  });

  it('fills in lines logged before the subscription from the stored log once it holds them, ahead of later lines', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    let row = { ...building, buildLog: 'a\n' };
    mockGetById.mockImplementation(async () => row);
    const res = await open();
    const body = res.text();
    await settle();

    // 'b' was logged before the subscription and is not stored yet; 'c' arrives live.
    mockSubscriber.emit('message', 'build:d1', line(4, 'c\n'));
    await settle();
    jest.advanceTimersByTime(CATCH_UP_MS);
    await settle();
    row = { ...building, buildLog: 'a\nb\n' };
    jest.advanceTimersByTime(CATCH_UP_MS);
    await settle();
    mockSubscriber.emit('message', 'build:d1', line(6, 'd\n'));
    mockSubscriber.emit('message', 'build:d1', done(8));

    const text = await body;
    expect(clientLog(text)).toBe('a\nb\nc\nd\n');
    expect(eventTypes(text)).toEqual(['existing', 'line', 'line', 'line', 'done']);
    expect(mockGetById).toHaveBeenCalledTimes(5);
  });

  it('skips lines the stored log already holds and takes the end of the log from the final row', async () => {
    mockGetById
      .mockResolvedValueOnce({ ...building, buildLog: 'a\n' })
      .mockResolvedValueOnce({ ...building, buildLog: 'a\nb\n' })
      .mockResolvedValueOnce({ status: 'DEPLOYED', buildLog: 'a\nb\nc\n' });
    const res = await open();
    const body = res.text();
    await settle();

    // 'b' is in the stored log read after subscribing; 'c' never arrives live.
    mockSubscriber.emit('message', 'build:d1', line(2, 'b\n'));
    mockSubscriber.emit('message', 'build:d1', done(6));

    const text = await body;
    expect(clientLog(text)).toBe('a\nb\nc\n');
    expect(eventTypes(text)).toEqual(['existing', 'line', 'line', 'done']);
  });

  it('closes the stream and the subscriber when Redis errors', async () => {
    mockGetById.mockResolvedValue(building);
    const res = await open();
    const body = res.text();
    await settle();

    mockSubscriber.emit('error', new Error('connection reset'));

    expect(eventTypes(await body)).toEqual(['existing']);
    expect(mockSubscriber.disconnect).toHaveBeenCalledTimes(1);
    expect(mockLogWarn).toHaveBeenCalledWith(expect.any(String), { deploymentId: 'd1', error: 'connection reset' });
  });

  it.each([
    ['the subscription fails', (): void => { mockSubscriber.subscribe.mockRejectedValueOnce(new Error('down')); }],
    ['the re-read fails', (): void => { mockGetById.mockRejectedValueOnce(new Error('gone')); }],
  ])('closes the stream and the subscriber when %s', async (_label, breakIt) => {
    mockGetById.mockResolvedValueOnce(building);
    breakIt();
    const res = await open();
    expect(eventTypes(await res.text())).toEqual(['existing']);
    expect(mockSubscriber.disconnect).toHaveBeenCalledTimes(1);
  });

  it('closes the subscriber when the client leaves', async () => {
    mockGetById.mockResolvedValue(building);
    const client = new AbortController();
    const res = await open(client.signal);
    const body = res.text();
    await settle();

    client.abort();

    expect(eventTypes(await body)).toEqual(['existing']);
    expect(mockSubscriber.disconnect).toHaveBeenCalledTimes(1);
  });

  it('does not subscribe for a client that left before the stream started', async () => {
    mockGetById.mockResolvedValue(building);
    const client = new AbortController();
    client.abort();
    const res = await open(client.signal);
    expect(eventTypes(await res.text())).toEqual(['existing']);
    expect(mockSubscriber.subscribe).not.toHaveBeenCalled();
    expect(mockSubscriber.disconnect).toHaveBeenCalledTimes(1);
  });

  it('ends the stream once the build has run past the job timeout and the grace for its own done', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    mockGetById.mockResolvedValue({ ...building, startedAt: new Date() });
    const res = await open();
    const body = res.text();
    await settle();

    jest.advanceTimersByTime(mockConfig.BULLMQ_JOB_TIMEOUT_MS + RECHECK_MS - 1);
    expect(mockSubscriber.disconnect).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);

    expect(eventTypes(await body)).toEqual(['existing']);
    expect(mockSubscriber.disconnect).toHaveBeenCalledTimes(1);
  });

  it('ends a stream opened on a build that has already run past the job timeout without waiting another timeout', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    mockGetById.mockResolvedValue({ ...building, startedAt: new Date(Date.now() - mockConfig.BULLMQ_JOB_TIMEOUT_MS - RECHECK_MS) });
    const res = await open();
    const body = res.text();
    await settle();

    jest.advanceTimersByTime(1);

    expect(eventTypes(await body)).toEqual(['existing']);
    expect(mockSubscriber.disconnect).toHaveBeenCalledTimes(1);
  });

  it('counts the job timeout from the build start, not from a stream opened while queued', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const timeout = mockConfig.BULLMQ_JOB_TIMEOUT_MS;
    let row: Record<string, unknown> = { status: 'QUEUED', buildLog: null };
    mockGetById.mockImplementation(async () => row);
    const res = await open();
    const body = res.text();
    await settle();

    // Still queued at the first re-check: keep waiting.
    jest.advanceTimersByTime(RECHECK_MS);
    await settle();
    expect(mockSubscriber.disconnect).not.toHaveBeenCalled();

    // The build starts halfway to the next re-check, so the stream stays open until it has run a full timeout plus the grace.
    jest.advanceTimersByTime(RECHECK_MS / 2);
    row = { status: 'BUILDING', buildLog: null, startedAt: new Date() };
    jest.advanceTimersByTime(RECHECK_MS / 2);
    await settle();
    jest.advanceTimersByTime(timeout + RECHECK_MS / 2 - 1);
    await settle();
    expect(mockSubscriber.disconnect).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);

    expect(eventTypes(await body)).toEqual([]);
    expect(mockSubscriber.disconnect).toHaveBeenCalledTimes(1);
  });

  it('sends done at the next re-check for a queued deployment cancelled without a done message', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    let row: Record<string, unknown> = { status: 'QUEUED', buildLog: null };
    mockGetById.mockImplementation(async () => row);
    const res = await open();
    const body = res.text();
    await settle();

    row = { status: 'CANCELLED', buildLog: null };
    jest.advanceTimersByTime(RECHECK_MS);

    expect(eventTypes(await body)).toEqual(['done']);
    expect(mockSubscriber.disconnect).toHaveBeenCalledTimes(1);
    expect(mockIsRunPending).not.toHaveBeenCalled();
  });

  it('sends the rest of the final log and done when the deadline re-read finds the build already finished', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    mockGetById
      .mockResolvedValueOnce(building)
      .mockResolvedValueOnce(building)
      .mockResolvedValueOnce({ status: 'DEPLOYED', buildLog: 'step 1\nok\n' });
    const res = await open();
    const body = res.text();
    await settle();

    jest.advanceTimersByTime(mockConfig.BULLMQ_JOB_TIMEOUT_MS + RECHECK_MS);

    const text = await body;
    expect(eventTypes(text)).toEqual(['existing', 'line', 'done']);
    expect(clientLog(text)).toBe('step 1\nok\n');
    expect(mockSubscriber.disconnect).toHaveBeenCalledTimes(1);
  });

  it('after a worker restart, streams the re-run of the job from its start, after what the client has', async () => {
    mockGetById.mockResolvedValue(building);
    const res = await open();
    const body = res.text();
    await settle();

    mockSubscriber.emit('message', 'build:d1', restart);
    mockSubscriber.emit('message', 'build:d1', line(0, 'retry\n'));
    mockSubscriber.emit('message', 'build:d1', done(6));

    const text = await body;
    expect(eventTypes(text)).toEqual(['existing', 'line', 'done']);
    expect(clientLog(text)).toBe('step 1\nretry\n');
    expect(mockGetById).toHaveBeenCalledTimes(2);
  });

  /** Opens a stream on a build a worker restart then fails, its job still waiting for a worker past the job timeout. */
  async function restartAndWait(): Promise<{ body: Promise<string>; setRow: (next: Record<string, unknown>) => void; setPending: (next: boolean) => void }> {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    let row: Record<string, unknown> = building;
    let pending = true;
    mockGetById.mockImplementation(async () => row);
    mockIsRunPending.mockImplementation(async () => pending);
    const res = await open();
    const body = res.text();
    await settle();

    row = { ...building, status: 'FAILED' };
    mockSubscriber.emit('message', 'build:d1', restart);
    await settle();
    // Other builds hold every worker slot for longer than the job timeout backstop the restart replaced.
    for (let waited = 0; waited <= mockConfig.BULLMQ_JOB_TIMEOUT_MS + RECHECK_MS; waited += RECHECK_MS) {
      jest.advanceTimersByTime(RECHECK_MS);
      await settle();
    }
    expect(mockSubscriber.disconnect).not.toHaveBeenCalled();
    expect(mockIsRunPending).toHaveBeenCalledWith('d1');
    return { body, setRow: (next) => { row = next; }, setPending: (next) => { pending = next; } };
  }

  it('after a worker restart, streams a re-run that starts only once a worker is free', async () => {
    const { body, setRow } = await restartAndWait();

    setRow({ status: 'BUILDING', buildLog: null, startedAt: new Date() });
    jest.advanceTimersByTime(RECHECK_MS);
    await settle();
    mockSubscriber.emit('message', 'build:d1', line(0, 'retry\n'));
    mockSubscriber.emit('message', 'build:d1', done(6));

    const text = await body;
    expect(eventTypes(text)).toEqual(['existing', 'line', 'done']);
    expect(clientLog(text)).toBe('step 1\nretry\n');
  });

  it('ends a stream a worker restart cut short once its job is no longer pending, without repeating the log', async () => {
    const { body, setPending } = await restartAndWait();

    setPending(false);
    jest.advanceTimersByTime(RECHECK_MS);

    const text = await body;
    expect(eventTypes(text)).toEqual(['existing', 'done']);
    expect(clientLog(text)).toBe('step 1\n');
    expect(mockSubscriber.disconnect).toHaveBeenCalledTimes(1);
  });
});
