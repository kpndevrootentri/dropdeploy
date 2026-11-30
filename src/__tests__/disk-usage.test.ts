import { diskUsageFromDf, siteDiskUsageFromDf, topSites, type SiteDiskUsage } from '@/lib/disk-usage';

describe('diskUsageFromDf', () => {
  it('reads the per-type totals of API 1.52 and later', () => {
    expect(diskUsageFromDf({
      ImageUsage: { TotalCount: 4, TotalSize: 1000, Reclaimable: 600 },
      ContainerUsage: { TotalCount: 3, TotalSize: 50, Reclaimable: 10 },
      VolumeUsage: { TotalCount: 2, TotalSize: 70, Reclaimable: 0 },
      BuildCacheUsage: { TotalCount: 9, TotalSize: 300, Reclaimable: 200 },
    })).toEqual({
      images: { count: 4, sizeBytes: 1000, reclaimableBytes: 600 },
      containers: { count: 3, sizeBytes: 50 },
      volumes: { count: 2, sizeBytes: 70 },
      buildCache: { sizeBytes: 300, reclaimableBytes: 200 },
    });
  });

  it('totals the per-object lists of older daemons, skipping sizes Docker did not compute', () => {
    expect(diskUsageFromDf({
      LayersSize: 1000,
      Images: [
        { Size: 400, SharedSize: 100, Containers: 1 },
        { Size: 500, SharedSize: 100, Containers: 0 },
      ],
      Containers: [{ SizeRw: 20 }, { SizeRw: -1 }, {}],
      Volumes: [{ UsageData: { Size: 70 } }, { UsageData: { Size: -1 } }, { UsageData: null }],
      BuildCache: [
        { Size: 100, InUse: true, Shared: false },
        { Size: 200, InUse: false, Shared: false },
        { Size: 999, InUse: false, Shared: true },
      ],
    })).toEqual({
      images: { count: 2, sizeBytes: 1000, reclaimableBytes: 700 },
      containers: { count: 3, sizeBytes: 20 },
      volumes: { count: 3, sizeBytes: 70 },
      buildCache: { sizeBytes: 300, reclaimableBytes: 200 },
    });
  });
});

describe('siteDiskUsageFromDf', () => {
  const MB = 1024 * 1024;

  it('adds up each site from a verbose df and ignores everything our naming scheme did not build', () => {
    const sites = siteDiskUsageFromDf({
      ImageUsage: {
        TotalCount: 5,
        Items: [
          { RepoTags: ['dropdeploy/blog:latest'], Size: 300 * MB, SharedSize: 200 * MB, Containers: 1 },
          // A superseded build of the same site that kept a tag.
          { RepoTags: ['dropdeploy/blog:old'], Size: 250 * MB, SharedSize: -1, Containers: 0 },
          { RepoTags: ['dropdeploy/shop:latest', 'dropdeploy/shop:v2'], Size: 50 * MB, SharedSize: 0, Containers: 1 },
          { RepoTags: ['postgres:16', 'dropdeploy-blog:latest'], Size: 400 * MB, SharedSize: 0, Containers: 1 },
          { RepoTags: null, Size: 90 * MB, SharedSize: 0, Containers: 0 },
        ],
      },
      ContainerUsage: {
        Items: [
          { Names: ['/dropdeploy-blog'], SizeRw: 5 * MB },
          { Names: ['/dropdeploy-shop'], SizeRw: -1 },
          { Names: ['/dropdeploy-caddy'], SizeRw: 70 * MB },
          { Names: ['/postgres'], SizeRw: 80 * MB },
          { Names: ['/dropdeploy-Bad_Name'], SizeRw: 1 * MB },
        ],
      },
      VolumeUsage: {
        Items: [
          { Name: 'dropdeploy-data-blog', UsageData: { Size: 20 * MB } },
          { Name: 'dropdeploy-data-shop', UsageData: null },
          { Name: 'pgdata', UsageData: { Size: 900 * MB } },
          { Name: 'dropdeploy-blog', UsageData: { Size: 9 * MB } },
        ],
      },
    }, { blog: 2 * MB, notes: 1 * MB });

    expect(sites).toEqual(expect.arrayContaining([
      { slug: 'blog', dataBytes: 20 * MB, containerBytes: 5 * MB, imageBytes: 350 * MB, staticBytes: 2 * MB, totalBytes: 377 * MB },
      { slug: 'shop', dataBytes: 0, containerBytes: 0, imageBytes: 50 * MB, staticBytes: 0, totalBytes: 50 * MB },
      { slug: 'notes', dataBytes: 0, containerBytes: 0, imageBytes: 0, staticBytes: 1 * MB, totalBytes: 1 * MB },
    ]));
    expect(sites).toHaveLength(3);
  });

  it('reads the per-object lists of older daemons', () => {
    expect(siteDiskUsageFromDf({
      Images: [{ RepoTags: ['dropdeploy/blog:latest'], Size: 30, SharedSize: 10, Containers: 1 }],
      Containers: [{ Names: ['/dropdeploy-blog'], SizeRw: 4 }],
      Volumes: [{ Name: 'dropdeploy-data-blog', UsageData: { Size: 6 } }],
    })).toEqual([{ slug: 'blog', dataBytes: 6, containerBytes: 4, imageBytes: 20, staticBytes: 0, totalBytes: 30 }]);
  });
});

describe('topSites', () => {
  const site = (slug: string, totalBytes: number): SiteDiskUsage =>
    ({ slug, dataBytes: totalBytes, containerBytes: 0, imageBytes: 0, staticBytes: 0, totalBytes });

  it('keeps the largest n, largest first, ties by slug', () => {
    expect(topSites([site('a', 1), site('c', 5), site('b', 5), site('d', 3)], 3).map((s) => s.slug))
      .toEqual(['b', 'c', 'd']);
  });
});
