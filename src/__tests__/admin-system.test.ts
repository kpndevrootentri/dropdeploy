// Redis that is down: the shared client queues every command and never answers.
jest.mock('@/lib/redis', () => ({
  ...jest.requireActual('@/lib/redis'),
  getRedisConnection: () => ({ get: () => new Promise(() => {}) }),
}));
jest.mock('@/lib/queue', () => ({
  getDeploymentQueue: () => ({ getJobCounts: () => new Promise(() => {}) }),
}));
jest.mock('@/lib/get-session', () => ({ getSession: async () => ({ userId: 'admin', role: 'CONTRIBUTOR' }) }));
jest.mock('@/lib/require-contributor', () => ({ requireContributor: () => undefined }));
jest.mock('@/lib/config', () => ({ getConfig: () => ({ BULLMQ_JOB_TIMEOUT_MS: 15 * 60_000 }) }));
const mockFindMany = jest.fn(async () => []);
const mockProjectFindMany = jest.fn(async (): Promise<unknown[]> => []);
jest.mock('@/lib/prisma', () => ({
  prisma: { deployment: { findMany: mockFindMany }, project: { findMany: mockProjectFindMany } },
}));
const mockDiskUsage = jest.fn(async (): Promise<unknown> => null);
const mockSiteDiskUsage = jest.fn(async (): Promise<unknown> => null);
jest.mock('@/lib/docker-ops', () => ({ dockerOps: { diskUsage: mockDiskUsage, siteDiskUsage: mockSiteDiskUsage } }));

import { NextRequest } from 'next/server';
import { getWorkerHeartbeat } from '@/lib/worker-health';
import { GET } from '@/app/api/admin/system/route';

describe('system health while Redis is unreachable', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('reports the worker as dead instead of hanging', async () => {
    const heartbeat = getWorkerHeartbeat();
    await jest.advanceTimersByTimeAsync(2_000);
    await expect(heartbeat).resolves.toEqual({ alive: false });
  });

  it('answers with no queue counts and a dead worker instead of hanging', async () => {
    const res = GET(new NextRequest('http://localhost/api/admin/system'));
    await jest.advanceTimersByTimeAsync(2_000);
    const body = await (await res).json();
    expect(body.data.worker).toEqual({ alive: false });
    expect(body.data.queue).toBeNull();
  });

  it('times a build from when it started, not from when it was queued', async () => {
    const res = GET(new NextRequest('http://localhost/api/admin/system'));
    await jest.advanceTimersByTimeAsync(2_000);
    await res;
    const cutoff = expect.any(Date);
    expect(mockFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        OR: [
          { status: 'BUILDING', startedAt: { lt: cutoff } },
          { status: 'QUEUED', createdAt: { lt: cutoff } },
        ],
      },
    }));
  });
});

describe('Docker disk usage on the System tab', () => {
  let getSystem: typeof GET;
  beforeEach(async () => {
    jest.useFakeTimers();
    // A fresh route per test: it keeps disk use by site between requests.
    jest.resetModules();
    ({ GET: getSystem } = await import('@/app/api/admin/system/route'));
  });
  afterEach(() => jest.useRealTimers());

  it('answers without disk usage instead of hanging when Docker is slow', async () => {
    mockDiskUsage.mockReturnValueOnce(new Promise(() => {}));
    mockSiteDiskUsage.mockReturnValueOnce(new Promise(() => {}));
    const res = getSystem(new NextRequest('http://localhost/api/admin/system'));
    await jest.advanceTimersByTimeAsync(5_000);
    const body = await (await res).json();
    expect(body.success).toBe(true);
    expect(body.data.disk).toBeNull();
    expect(body.data.sites).toBeNull();
    expect(body.data.stuck).toEqual([]);
  });

  it('lists the 25 largest sites that are projects, with the project to open', async () => {
    const site = (slug: string, totalBytes: number) =>
      ({ slug, dataBytes: totalBytes, containerBytes: 0, imageBytes: 0, staticBytes: 0, totalBytes });
    const slugs = Array.from({ length: 30 }, (_, i) => `site-${i}`);
    mockSiteDiskUsage.mockResolvedValueOnce([...slugs.map((slug, i) => site(slug, i + 1)), site('blog-next-abcd1234', 999)]);
    mockProjectFindMany.mockResolvedValueOnce(slugs.map((slug) => ({ id: `id-${slug}`, name: slug, slug, user: { email: 'o@x.io' } })));

    const res = getSystem(new NextRequest('http://localhost/api/admin/system'));
    await jest.advanceTimersByTimeAsync(2_000);
    const { data } = await (await res).json();

    expect(data.sites).toHaveLength(25);
    expect(data.sites[0]).toEqual({ ...site('site-29', 30), project: { id: 'id-site-29', name: 'site-29', user: { email: 'o@x.io' } } });
    expect(data.sites.map((s: { slug: string }) => s.slug)).not.toContain('blog-next-abcd1234');
    expect(mockProjectFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { slug: { in: expect.arrayContaining(['site-0', 'blog-next-abcd1234']) } },
    }));
  });

  it('reads disk use by site at most every 5 minutes', async () => {
    const usage = [{ slug: 'shop', dataBytes: 1, containerBytes: 0, imageBytes: 0, staticBytes: 0, totalBytes: 1 }];
    mockSiteDiskUsage.mockResolvedValue(usage);
    mockProjectFindMany.mockResolvedValue([{ id: 'p1', name: 'shop', slug: 'shop', user: { email: 'o@x.io' } }]);
    const poll = async () => {
      const res = getSystem(new NextRequest('http://localhost/api/admin/system'));
      await jest.advanceTimersByTimeAsync(2_000);
      return (await (await res).json()).data.sites;
    };
    mockSiteDiskUsage.mockClear();

    expect(await poll()).toHaveLength(1);
    expect(await poll()).toHaveLength(1);
    expect(mockSiteDiskUsage).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    await poll();
    expect(mockSiteDiskUsage).toHaveBeenCalledTimes(2);
    mockSiteDiskUsage.mockReset();
    mockProjectFindMany.mockReset();
  });

  it('keeps a reading that outlasts the request, and starts no second one meanwhile', async () => {
    const usage = [{ slug: 'shop', dataBytes: 1, containerBytes: 0, imageBytes: 0, staticBytes: 0, totalBytes: 1 }];
    mockSiteDiskUsage.mockReturnValueOnce(new Promise((resolve) => setTimeout(() => resolve(usage), 8_000)));
    mockProjectFindMany.mockResolvedValueOnce([{ id: 'p1', name: 'shop', slug: 'shop', user: { email: 'o@x.io' } }]);

    const first = getSystem(new NextRequest('http://localhost/api/admin/system'));
    await jest.advanceTimersByTimeAsync(5_000);
    expect((await (await first).json()).data.sites).toBeNull();

    const second = getSystem(new NextRequest('http://localhost/api/admin/system'));
    await jest.advanceTimersByTimeAsync(5_000);
    expect((await (await second).json()).data.sites).toHaveLength(1);
    expect(mockSiteDiskUsage).toHaveBeenCalledTimes(1);
  });
});
