import { DockerService } from '@/services/docker/docker.service';

/** A DockerService whose container is running, has printed nothing, and never answers (host port 1 refuses). */
function serviceWith(hostConfig: object) {
  const service = new DockerService({ socketPath: '/nonexistent.sock' });
  jest.spyOn(service['docker'], 'getContainer').mockReturnValue({
    inspect: async () => ({ State: { Running: true, Restarting: false, ExitCode: 0 }, RestartCount: 0, HostConfig: hostConfig }),
    logs: async () => Buffer.alloc(0),
  } as never);
  return service;
}

describe('DockerService.waitUntilReady', () => {
  it('names the published port, not other ports the base image exposes', async () => {
    // WordPress's base image also exposes 80; the template's app port is 8080.
    const service = serviceWith({ PortBindings: { '8080/tcp': [{ HostIp: '127.0.0.1', HostPort: '1' }] } });
    await expect(service.waitUntilReady('blog-candidate', 1, 1000)).rejects.toThrow(
      'The app did not start listening on 0.0.0.0:8080 within 1s.\n(no output)',
    );
  });

  it('keeps the plain message when no port is published', async () => {
    const service = serviceWith({});
    await expect(service.waitUntilReady('shop-candidate', 1, 1000)).rejects.toThrow('The app did not start listening within 1s.');
  });
});
