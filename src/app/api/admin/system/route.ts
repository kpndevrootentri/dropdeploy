import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/get-session';
import { requireContributor } from '@/lib/require-contributor';
import { prisma } from '@/lib/prisma';
import { getDeploymentQueue } from '@/lib/queue';
import { getWorkerHeartbeat } from '@/lib/worker-health';
import { withRedisTimeout } from '@/lib/redis';
import { dockerOps } from '@/lib/docker-ops';
import { topSites, type SiteDiskUsage } from '@/lib/disk-usage';
import { getConfig } from '@/lib/config';
import { handleApiError } from '@/lib/api-error';
import { createLogger } from '@/lib/logger';

const log = createLogger('admin-system');

/**
 * Disk use by site changes slowly and is costly to read (a verbose `docker system df` and a
 * walk of the static folders), while the page polls every 20 s: read it at most every 5 minutes.
 */
const SITE_USAGE_TTL_MS = 5 * 60_000;
let siteUsageCache: { at: number; sites: SiteDiskUsage[] } | null = null;
/** The reading in progress, shared by every request that comes while it runs. */
let siteUsageReading: Promise<SiteDiskUsage[]> | null = null;

async function readSiteUsage(): Promise<SiteDiskUsage[] | null> {
  if (siteUsageCache && Date.now() - siteUsageCache.at < SITE_USAGE_TTL_MS) return siteUsageCache.sites;
  // One reading at a time, and one that outlasts this request still fills the cache: on a host
  // where it takes longer than the page waits, the next poll shows it instead of starting another.
  siteUsageReading ??= dockerOps.siteDiskUsage()
    .then((sites) => {
      siteUsageCache = { at: Date.now(), sites };
      return sites;
    })
    .finally(() => {
      siteUsageReading = null;
    });
  // A failed reading is not cached, so the next poll tries again.
  return withRedisTimeout(siteUsageReading, 5_000).catch((err: unknown) => {
    log.warn('Could not read disk use by site', { error: String(err) });
    return null;
  });
}

/**
 * GET /api/admin/system
 * Worker heartbeat, deployment queue counts, Docker disk usage, the sites
 * using the most disk and deployments that have sat in QUEUED or BUILDING for
 * longer than a build is allowed to take. Contributor-only.
 */
export async function GET(req: NextRequest): Promise<NextResponse<unknown>> {
  try {
    const session = await getSession(req);
    requireContributor(session);

    // A build that outlives the job timeout has been abandoned, so anything older is stuck.
    const stuckAfterMs = getConfig().BULLMQ_JOB_TIMEOUT_MS;
    const cutoff = new Date(Date.now() - stuckAfterMs);

    const [worker, queue, disk, siteUsage, stuck] = await Promise.all([
      getWorkerHeartbeat(),
      withRedisTimeout(getDeploymentQueue().getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed'))
        .catch((err: unknown) => {
          log.warn('Could not read deployment queue counts', { error: String(err) });
          return null;
        }),
      // Goes through Redis to the worker, then the Docker daemon: either can stall.
      withRedisTimeout(dockerOps.diskUsage(), 5_000)
        .catch((err: unknown) => {
          log.warn('Could not read Docker disk usage', { error: String(err) });
          return null;
        }),
      readSiteUsage(),
      prisma.deployment.findMany({
        // The build timeout runs from build start, so time spent waiting in the queue does not count against a build.
        where: {
          OR: [
            { status: 'BUILDING', startedAt: { lt: cutoff } },
            { status: 'QUEUED', createdAt: { lt: cutoff } },
          ],
        },
        orderBy: { createdAt: 'asc' },
        take: 50,
        select: {
          id: true,
          status: true,
          buildStep: true,
          createdAt: true,
          startedAt: true,
          project: { select: { id: true, name: true, slug: true, user: { select: { email: true } } } },
        },
      }),
    ]);

    // Only real projects are listed: a slug-shaped name with no project (a deploy's candidate container) is dropped.
    const projects = siteUsage?.length
      ? await prisma.project.findMany({
        where: { slug: { in: siteUsage.map((s) => s.slug) } },
        select: { id: true, name: true, slug: true, user: { select: { email: true } } },
      })
      : [];
    const bySlug = new Map(projects.map(({ slug, ...project }) => [slug, project]));
    const sites = siteUsage && topSites(siteUsage.filter((s) => bySlug.has(s.slug)), 25)
      .map((s) => ({ ...s, project: bySlug.get(s.slug) }));

    return NextResponse.json({
      success: true,
      data: { worker, queue, disk, sites, stuck, stuckAfterMinutes: Math.round(stuckAfterMs / 60_000) },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
