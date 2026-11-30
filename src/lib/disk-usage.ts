import { PLATFORM_RESOURCE_SLUGS } from '@/lib/reserved-slugs';

/** Docker's disk usage as totals only: no image, container or volume names, labels or env. */
export interface DiskUsage {
  images: { count: number; sizeBytes: number; reclaimableBytes: number };
  containers: { count: number; sizeBytes: number };
  volumes: { count: number; sizeBytes: number };
  buildCache: { sizeBytes: number; reclaimableBytes: number };
}

interface RawTotals {
  TotalCount?: number;
  TotalSize?: number;
  Reclaimable?: number;
}

interface RawImage { Size: number; SharedSize: number; Containers: number; RepoTags?: string[] | null }
interface RawContainer { SizeRw?: number; Names?: string[] }
interface RawVolume { Name?: string; UsageData?: { Size: number } | null }

/**
 * The fields of `GET /system/df` read here. API 1.52 added per-type totals,
 * with the objects under `Items` when asked with `verbose`; 1.53 dropped the
 * per-object lists older daemons return instead.
 */
export interface RawDiskUsage {
  ImageUsage?: RawTotals & { Items?: RawImage[] };
  ContainerUsage?: RawTotals & { Items?: RawContainer[] };
  VolumeUsage?: RawTotals & { Items?: RawVolume[] };
  BuildCacheUsage?: RawTotals;
  LayersSize?: number;
  Images?: RawImage[];
  Containers?: RawContainer[];
  Volumes?: RawVolume[];
  BuildCache?: { Size: number; InUse: boolean; Shared: boolean }[];
}

/** Docker reports -1 for a size it did not compute. */
const sum = (sizes: (number | undefined)[]): number =>
  sizes.reduce<number>((total, size) => total + (size && size > 0 ? size : 0), 0);

export function diskUsageFromDf(df: RawDiskUsage): DiskUsage {
  if (df.ImageUsage) {
    const { ImageUsage: i, ContainerUsage: c, VolumeUsage: v, BuildCacheUsage: b } = df;
    return {
      images: { count: i.TotalCount ?? 0, sizeBytes: i.TotalSize ?? 0, reclaimableBytes: i.Reclaimable ?? 0 },
      containers: { count: c?.TotalCount ?? 0, sizeBytes: c?.TotalSize ?? 0 },
      volumes: { count: v?.TotalCount ?? 0, sizeBytes: v?.TotalSize ?? 0 },
      buildCache: { sizeBytes: b?.TotalSize ?? 0, reclaimableBytes: b?.Reclaimable ?? 0 },
    };
  }

  // Older daemons: total the lists the way `docker system df` does.
  const images = df.Images ?? [];
  const imagesSize = df.LayersSize ?? 0;
  const imagesInUse = sum(images.filter((i) => i.Containers > 0 && i.SharedSize >= 0).map((i) => i.Size - i.SharedSize));
  const cache = (df.BuildCache ?? []).filter((c) => !c.Shared);
  return {
    images: { count: images.length, sizeBytes: imagesSize, reclaimableBytes: Math.max(0, imagesSize - imagesInUse) },
    containers: { count: df.Containers?.length ?? 0, sizeBytes: sum((df.Containers ?? []).map((c) => c.SizeRw)) },
    volumes: { count: df.Volumes?.length ?? 0, sizeBytes: sum((df.Volumes ?? []).map((v) => v.UsageData?.Size)) },
    buildCache: {
      sizeBytes: sum(cache.map((c) => c.Size)),
      reclaimableBytes: sum(cache.filter((c) => !c.InUse).map((c) => c.Size)),
    },
  };
}

/** One site's disk use in bytes, keyed by project slug only. */
export interface SiteDiskUsage {
  slug: string;
  dataBytes: number;
  containerBytes: number;
  /** Layers no other image shares, so shared base layers are not counted at all. */
  imageBytes: number;
  staticBytes: number;
  totalBytes: number;
}

/** A project slug (see project.repository). Dots never appear, so staging folders do not match. */
const SLUG = '[a-z0-9][a-z0-9-]{0,62}';
export const SITE_FOLDER = new RegExp(`^${SLUG}$`);
// The names docker.service builds from a slug: dataVolumeName, liveContainerName, `dropdeploy/<slug>:<tag>`.
const VOLUME = new RegExp(`^dropdeploy-data-(${SLUG})$`);
const CONTAINER = new RegExp(`^/?dropdeploy-(${SLUG})$`);
const IMAGE = new RegExp(`^dropdeploy/(${SLUG}):`);

/**
 * Per-site totals from a verbose `docker system df` and the static folder
 * sizes. Only names our own scheme builds from a slug count, and only the
 * slug leaves here: other containers, volumes and images are skipped.
 */
export function siteDiskUsageFromDf(df: RawDiskUsage, staticBytes: Record<string, number> = {}): SiteDiskUsage[] {
  const sites = new Map<string, SiteDiskUsage>();
  const add = (slug: string | undefined, part: 'dataBytes' | 'containerBytes' | 'imageBytes' | 'staticBytes', bytes: number | undefined): void => {
    if (!slug || !bytes || bytes <= 0) return;
    const site = sites.get(slug) ?? { slug, dataBytes: 0, containerBytes: 0, imageBytes: 0, staticBytes: 0, totalBytes: 0 };
    site[part] += bytes;
    site.totalBytes += bytes;
    sites.set(slug, site);
  };

  for (const v of df.VolumeUsage?.Items ?? df.Volumes ?? []) add(v.Name?.match(VOLUME)?.[1], 'dataBytes', v.UsageData?.Size);
  for (const c of df.ContainerUsage?.Items ?? df.Containers ?? []) {
    const slug = c.Names?.[0]?.match(CONTAINER)?.[1];
    // `dropdeploy-caddy` is the edge, never a project's container.
    if (slug && !PLATFORM_RESOURCE_SLUGS.includes(slug)) add(slug, 'containerBytes', c.SizeRw);
  }
  for (const i of df.ImageUsage?.Items ?? df.Images ?? []) {
    const slug = (i.RepoTags ?? []).map((tag) => tag.match(IMAGE)?.[1]).find(Boolean);
    add(slug, 'imageBytes', i.SharedSize >= 0 ? i.Size - i.SharedSize : i.Size);
  }
  for (const [slug, bytes] of Object.entries(staticBytes)) add(slug, 'staticBytes', bytes);
  return [...sites.values()];
}

/** The `n` sites using the most disk, largest first. */
export const topSites = (sites: SiteDiskUsage[], n: number): SiteDiskUsage[] =>
  [...sites].sort((a, b) => b.totalBytes - a.totalBytes || a.slug.localeCompare(b.slug)).slice(0, n);
