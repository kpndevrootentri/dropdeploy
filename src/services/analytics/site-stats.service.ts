/**
 * Daily site totals: the worker's daily job rolls proxy_hits up into site_daily_stats (kept 13 months,
 * past the hit retention), and emails the admins about sites whose traffic spiked or failed yesterday.
 */

import type { Redis } from 'ioredis';
import {
  siteDailyStatRepository,
  type DailyTotals,
  type ISiteDailyStatRepository,
} from '@/repositories/site-daily-stat.repository';
import { userRepository, type IUserRepository } from '@/repositories/user.repository';
import { platformSettingsService, type PlatformSettings } from '@/services/platform-settings/platform-settings.service';
import { emailService, sendToEach, type EmailService } from '@/services/email';
import { appUrl, isEmailConfigured } from '@/lib/email';
import { getConfig } from '@/lib/config';
import { createLogger } from '@/lib/logger';
import { getRedisConnection, withRedisTimeout } from '@/lib/redis';

const log = createLogger('site-stats');

const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_MONTHS = 13;
/** Per alerted day, so a worker restart does not email the same day again. */
const ALERT_KEY = 'traffic-alert:';
const ALERT_KEY_TTL_S = 2 * 24 * 60 * 60;

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The last `days` UTC days (YYYY-MM-DD), oldest first, today included. */
export function lastDays(days: number, now: Date): string[] {
  return Array.from({ length: days }, (_, i) => dayOf(now.getTime() - (days - 1 - i) * DAY_MS));
}

/** Sums of daily totals, as the stat cards show them. Every view of a stored day counts as in a session. */
export function sumTotals(rows: DailyTotals[]): { views: number; visitors: number; sessions: number; sessionViews: number; bounces: number } {
  const sum = { views: 0, visitors: 0, sessions: 0, sessionViews: 0, bounces: 0 };
  for (const r of rows) {
    sum.views += r.views;
    sum.visitors += r.visitors;
    sum.sessions += r.sessions;
    sum.bounces += r.bounces;
  }
  sum.sessionViews = sum.views;
  return sum;
}

export class SiteStatsService {
  constructor(
    private readonly stats: ISiteDailyStatRepository = siteDailyStatRepository,
    private readonly settings: { get(): Promise<PlatformSettings> } = platformSettingsService,
    private readonly users: Pick<IUserRepository, 'findActiveAdminEmails'> = userRepository,
    private readonly email: Pick<EmailService, 'send'> = emailService,
    private readonly redis: () => Pick<Redis, 'set' | 'del'> = getRedisConnection,
    private readonly emailOn: () => boolean = isEmailConfigured,
  ) {}

  /**
   * One row per day of the last `days` UTC days, zeros included. Recent days are counted live from
   * proxy_hits; days near or past the hit retention, whose hits may be partly deleted, come from the
   * stored totals.
   */
  async daily(projectId: string, days: number, retentionDays: number, now = new Date()): Promise<DailyTotals[]> {
    const dayList = lastDays(days, now);
    const from = dayList[0];
    const recent = dayOf(now.getTime() - (retentionDays - 2) * DAY_MS);
    const liveFrom = recent > from ? recent : from;
    const [stored, live] = await Promise.all([
      liveFrom > from ? this.stats.stored(projectId, from, liveFrom) : [],
      this.stats.live(projectId, liveFrom),
    ]);
    const byDay = new Map([...stored, ...live].map((row) => [row.date, row]));
    return dayList.map((date) => byDay.get(date) ?? { date, views: 0, visitors: 0, sessions: 0, bounces: 0 });
  }

  /** The longer ranges worth offering: each only once the site has totals older than the range below it. */
  async historyRanges(projectId: string, now = new Date()): Promise<number[]> {
    const oldest = await this.stats.oldestDay(projectId);
    if (!oldest) return [];
    return ([[180, 90], [365, 180]] as const)
      .filter(([, below]) => oldest < dayOf(now.getTime() - below * DAY_MS))
      .map(([range]) => range);
  }

  /**
   * The daily job. Must run before the hit prune, which deletes what the totals are made from.
   * Rewrites the newest stored day through yesterday (all retained days on the first run), drops
   * totals older than 13 months, then sends the traffic alert for yesterday.
   */
  async runDaily(now = new Date()): Promise<{ written: number; deleted: number }> {
    const today = dayOf(now.getTime());
    const yesterday = dayOf(now.getTime() - DAY_MS);
    const latest = await this.stats.latestDay();
    // The oldest retained day is partly pruned; rolling it up would store (or overwrite with) short counts.
    const firstWhole = dayOf(now.getTime() - ((await this.settings.get()).proxyHitRetentionDays - 1) * DAY_MS);
    const from = latest && latest > firstWhole ? latest : firstWhole;
    const written = await this.stats.rollup(from < yesterday ? from : yesterday, today);
    const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - KEEP_MONTHS, now.getUTCDate()));
    const deleted = await this.stats.deleteBefore(dayOf(cutoff.getTime()));
    await this.alert(yesterday, today);
    return { written, deleted };
  }

  /** One summary email to every active admin, at most once per day (retried on a later run if none got through); nothing when all is well or email is off. */
  private async alert(day: string, next: string): Promise<void> {
    if (!this.emailOn()) return;
    const [spikes, failing] = await Promise.all([this.stats.spikes(day), this.stats.errorSites(day, next)]);
    if (spikes.length === 0 && failing.length === 0) return;
    const admins = await this.users.findActiveAdminEmails();
    if (admins.length === 0) return;
    let claimed: 'OK' | null;
    try {
      claimed = await withRedisTimeout(this.redis().set(`${ALERT_KEY}${day}`, '1', 'EX', ALERT_KEY_TTL_S, 'NX'));
    } catch (err) {
      log.error('Could not check whether the traffic alert went out; no email sent', { error: String(err) });
      return;
    }
    if (claimed !== 'OK') return;

    // Hosts, not names: owners can put anything in a project's name.
    const host = (slug: string) => `${slug}.${getConfig().BASE_DOMAIN}`;
    const sections: string[] = [];
    if (spikes.length > 0) {
      sections.push(`Traffic spikes (over 5 times the daily average of the 14 days before):\n` +
        spikes.map((s) => `- ${host(s.slug)}: ${s.views.toLocaleString('en')} views, average ${Math.round(s.average).toLocaleString('en')}`).join('\n'));
    }
    if (failing.length > 0) {
      sections.push(`Server errors (over 20% of page loads answered 5xx):\n` +
        failing.map((s) => `- ${host(s.slug)}: ${Math.round((100 * s.errors) / s.views)}% of ${s.views.toLocaleString('en')} page loads`).join('\n'));
    }
    const count = spikes.length + failing.length;
    const subject = `Traffic alert for ${day}: ${count} site${count === 1 ? '' : 's'} to check`;
    const text = `On ${day} (UTC):\n\n${sections.join('\n\n')}\n\n` +
      `See the admin Analytics page:\n${appUrl('/dashboard/admin/analytics')}\n\n` +
      `You get at most one of these emails a day.\n`;
    if (await sendToEach(this.email, admins, { kind: 'traffic', subject, text })) return;
    // Nobody got it: let the next run (e.g. a worker restart) try again.
    await withRedisTimeout(this.redis().del(`${ALERT_KEY}${day}`)).catch((err: unknown) => {
      log.warn('Could not release the traffic alert claim', { error: String(err) });
    });
  }
}

export const siteStatsService = new SiteStatsService();
