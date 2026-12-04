import { getEventListeners } from 'events';
import { DockerService } from '@/services/docker/docker.service';
import { sleep } from '@/lib/utils';

/** A DockerService whose container is running, has printed nothing, and never answers (host port 1 refuses). */
function serviceWith(hostConfig: object) {
  const service = new DockerService({ socketPath: '/nonexistent.sock' });
  const inspect = jest.fn(async () => ({ State: { Running: true, Restarting: false, ExitCode: 0 }, RestartCount: 0, HostConfig: hostConfig }));
  jest.spyOn(service['docker'], 'getContainer').mockReturnValue({ inspect, logs: async () => Buffer.alloc(0) } as never);
  return { service, inspect };
}

describe('DockerService.waitUntilReady', () => {
  it('names the published port, not other ports the base image exposes', async () => {
    // WordPress's base image also exposes 80; the template's app port is 8080.
    const { service } = serviceWith({ PortBindings: { '8080/tcp': [{ HostIp: '127.0.0.1', HostPort: '1' }] } });
    await expect(service.waitUntilReady('blog-candidate', 1, 1000)).rejects.toThrow(
      'The app did not start listening on 0.0.0.0:8080 within 1s.\n(no output)',
    );
  });

  it('keeps the plain message when no port is published', async () => {
    const { service } = serviceWith({});
    await expect(service.waitUntilReady('shop-candidate', 1, 1000)).rejects.toThrow('The app did not start listening within 1s.');
  });
});

describe('DockerService.waitUntilReady on an aborted build', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['setImmediate'] }));
  afterEach(() => jest.useRealTimers());

  it('inspects nothing once the build is aborted', async () => {
    const { service, inspect } = serviceWith({});
    const controller = new AbortController();
    controller.abort();
    await expect(service.waitUntilReady('shop-candidate', 1, 60_000, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(inspect).not.toHaveBeenCalled();
  });

  it('ends the poll sleep as soon as the build is aborted, without waiting it out', async () => {
    const { service, inspect } = serviceWith({});
    const controller = new AbortController();
    const wait = service.waitUntilReady('shop-candidate', 1, 60_000, controller.signal);
    // Until the first probe has failed and its 500 ms sleep has started.
    while (jest.getTimerCount() === 0) await new Promise((r) => setImmediate(r));
    controller.abort();
    await expect(wait).rejects.toMatchObject({ name: 'AbortError' });
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('sleep with a signal', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('resolves after the delay and leaves no abort listener behind', async () => {
    const controller = new AbortController();
    const done = sleep(500, controller.signal);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1);
    jest.advanceTimersByTime(500);
    await expect(done).resolves.toBeUndefined();
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  it("rejects with the signal's reason when it aborts, or at once when it already has", async () => {
    const controller = new AbortController();
    const done = sleep(500, controller.signal);
    controller.abort();
    await expect(done).rejects.toMatchObject({ name: 'AbortError' });
    expect(jest.getTimerCount()).toBe(0);
    await expect(sleep(500, controller.signal)).rejects.toBe(controller.signal.reason);
    expect(jest.getTimerCount()).toBe(0);
  });
});
