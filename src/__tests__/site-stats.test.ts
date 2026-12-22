jest.mock('@/lib/logger', () => ({ createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }) }));
jest.mock('@/lib/prisma', () => ({ prisma: {} }));
jest.mock('@/lib/utils', () => ({ ...jest.requireActual('@/lib/utils'), sleep: async () => {} }));

process.env.NEXT_PUBLIC_APP_URL = 'https://dash.test/';
process.env.BASE_DOMAIN = 'sites.test';

import { SiteStatsService, lastDays } from '@/services/analytics/site-stats.service';
import type { ISiteDailyStatRepository } from '@/repositories/site-daily-stat.repository';
import type { OutgoingEmail } from '@/services/email';

const NOW = new Date('2026-12-03T10:00:00Z');

function setup({ latest = '2026-12-01' as string | null, spikes = [] as { slug: string; views: number; average: number }[],
  errorSites = [] as { slug: string; views: number; errors: number }[], emailOn = true, claimed = 'OK' as 'OK' | null } = {}) {
  const stats: jest.Mocked<ISiteDailyStatRepository> = {
    rollup: jest.fn().mockResolvedValue(4),
    latestDay: jest.fn().mockResolvedValue(latest),
    oldestDay: jest.fn().mockResolvedValue(null),
    stored: jest.fn().mockResolvedValue([{ date: '2026-11-20', views: 5, visitors: 4, sessions: 3, bounces: 1 }]),
    live: jest.fn().mockResolvedValue([{ date: '2026-12-03', views: 2, visitors: 1, sessions: 1, bounces: 1 }]),
    deleteBefore: jest.fn().mockResolvedValue(7),
    spikes: jest.fn().mockResolvedValue(spikes),
    errorSites: jest.fn().mockResolvedValue(errorSites),
  };
  const email = { send: jest.fn<Promise<boolean>, [OutgoingEmail]>(async () => true) };
  const set = jest.fn().mockResolvedValue(claimed);
  const del = jest.fn().mockResolvedValue(1);
  const service = new SiteStatsService(
    stats,
    { get: async () => ({ proxyHitRetentionDays: 90 }) as never },
    { findActiveAdminEmails: async () => ['a@x.test', 'b@x.test'] },
    email,
    () => ({ set, del }) as never,
    () => emailOn,
  );
  return { service, stats, email, set, del };
}

describe('SiteStatsService.runDaily', () => {
  it('rewrites the newest stored day through yesterday and drops totals older than 13 months', async () => {
    const { service, stats } = setup();
    expect(await service.runDaily(NOW)).toEqual({ written: 4, deleted: 7 });
    expect(stats.rollup).toHaveBeenCalledWith('2026-12-01', '2026-12-03');
    expect(stats.deleteBefore).toHaveBeenCalledWith('2025-11-03');
  });

  it('backfills every retained day on the first run, and only yesterday once it is stored', async () => {
    const first = setup({ latest: null });
    await first.service.runDaily(NOW);
    expect(first.stats.rollup).toHaveBeenCalledWith('2026-09-05', '2026-12-03');
    // A stored day older than the retention is not rewritten from its partly pruned hits.
    const stale = setup({ latest: '2026-08-01' });
    await stale.service.runDaily(NOW);
    expect(stale.stats.rollup).toHaveBeenCalledWith('2026-09-05', '2026-12-03');
    const again = setup({ latest: '2026-12-02' });
    await again.service.runDaily(NOW);
    expect(again.stats.rollup).toHaveBeenCalledWith('2026-12-02', '2026-12-03');
  });

  it('emails nothing when nothing stood out yesterday, or email is off', async () => {
    const quiet = setup();
    await quiet.service.runDaily(NOW);
    expect(quiet.email.send).not.toHaveBeenCalled();
    expect(quiet.set).not.toHaveBeenCalled();

    const off = setup({ spikes: [{ slug: 'big', views: 900, average: 10 }], emailOn: false });
    await off.service.runDaily(NOW);
    expect(off.stats.spikes).not.toHaveBeenCalled();
    expect(off.email.send).not.toHaveBeenCalled();
  });

  it('sends each admin one "traffic" summary of yesterday, once per day', async () => {
    const { service, stats, email, set } = setup({
      spikes: [{ slug: 'big', views: 1200, average: 40.4 }],
      errorSites: [{ slug: 'broken', views: 80, errors: 30 }],
    });
    await service.runDaily(NOW);
    expect(stats.spikes).toHaveBeenCalledWith('2026-12-02');
    expect(stats.errorSites).toHaveBeenCalledWith('2026-12-02', '2026-12-03');
    expect(set).toHaveBeenCalledWith('traffic-alert:2026-12-02', '1', 'EX', expect.any(Number), 'NX');
    expect(email.send.mock.calls.map(([e]) => e.to)).toEqual(['a@x.test', 'b@x.test']);
    const sent = email.send.mock.calls[0][0];
    expect(sent.kind).toBe('traffic');
    expect(sent.subject).toBe('Traffic alert for 2026-12-02: 2 sites to check');
    expect(sent.text).toContain('- big.sites.test: 1,200 views, average 40');
    expect(sent.text).toContain('- broken.sites.test: 38% of 80 page loads');
    expect(sent.text).toContain('https://dash.test/dashboard/admin/analytics');

    expect(email.send).toHaveBeenCalledTimes(2);

    const failed = setup({ spikes: [{ slug: 'big', views: 1200, average: 40 }] });
    failed.email.send.mockResolvedValue(false);
    await failed.service.runDaily(NOW);
    expect(failed.del).toHaveBeenCalledWith('traffic-alert:2026-12-02');

    const repeat = setup({ spikes: [{ slug: 'big', views: 1200, average: 40 }], claimed: null });
    await repeat.service.runDaily(NOW);
    expect(repeat.email.send).not.toHaveBeenCalled();
  });
});

describe('SiteStatsService.daily', () => {
  it('fills every day, stored totals for days near the retention edge and live counts after', async () => {
    const { service, stats } = setup();
    const rows = await service.daily('p1', 180, 90, NOW);
    expect(rows).toHaveLength(180);
    expect(rows[0]).toEqual({ date: lastDays(180, NOW)[0], views: 0, visitors: 0, sessions: 0, bounces: 0 });
    expect(rows.find((r) => r.date === '2026-11-20')?.views).toBe(5);
    expect(rows[179]).toEqual({ date: '2026-12-03', views: 2, visitors: 1, sessions: 1, bounces: 1 });
    expect(stats.stored).toHaveBeenCalledWith('p1', '2026-06-07', '2026-09-06');
    expect(stats.live).toHaveBeenCalledWith('p1', '2026-09-06');
  });

  it('counts only live hits for a range inside the retention', async () => {
    const { service, stats } = setup();
    await service.daily('p1', 30, 90, NOW);
    expect(stats.stored).not.toHaveBeenCalled();
    expect(stats.live).toHaveBeenCalledWith('p1', '2026-11-04');
  });
});

describe('SiteStatsService.historyRanges', () => {
  it.each([
    [null, []],
    ['2026-10-01', []],
    ['2026-08-01', [180]],
    ['2026-01-01', [180, 365]],
  ])('oldest stored day %s offers %j', async (oldest, ranges) => {
    const { service, stats } = setup();
    stats.oldestDay.mockResolvedValue(oldest);
    expect(await service.historyRanges('p1', NOW)).toEqual(ranges);
  });
});
