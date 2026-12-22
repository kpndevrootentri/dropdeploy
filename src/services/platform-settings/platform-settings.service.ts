import type { PlatformSetting } from '@prisma/client';
import {
  platformSettingRepository,
  type IPlatformSettingRepository,
} from '@/repositories/platform-setting.repository';
import type { NewUserQuotas } from '@/repositories/user.repository';
import { getConfig } from '@/lib/config';
import { clearProxyCache } from '@/lib/proxy-cache';
import type { UpdatePlatformSettingsDto } from '@/validators/platform-settings.validator';

export type PlatformSettings = Omit<PlatformSetting, 'id' | 'updatedAt'>;

/** How long get() reuses a read. update() clears it in its own process; the other process (web app or worker) sees the change within this. */
export const SETTINGS_CACHE_TTL_MS = 30_000;

/** Mirrors the schema defaults; used until an admin first saves the settings. */
export const DEFAULT_PLATFORM_SETTINGS: PlatformSettings = {
  defaultProjectQuota: 5,
  defaultDomainQuota: 1,
  signupOpen: true,
  bannerMessage: null,
  proxyHitRetentionDays: 90,
  cohortsEnabled: false,
  emailDailyLimit: 1000,
  emailMonthlyLimit: 20000,
  resetEmailsPerDay: 200,
  analyticsScript: true,
};

function toSettings(row: PlatformSetting | null): PlatformSettings {
  if (!row) return DEFAULT_PLATFORM_SETTINGS;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { id, updatedAt, ...settings } = row;
  return settings;
}

/** Quotas for accounts created now, from the admin-editable platform settings. */
export function newUserQuotas(settings: Pick<PlatformSettings, 'defaultProjectQuota' | 'defaultDomainQuota'>): NewUserQuotas {
  return { projectQuota: settings.defaultProjectQuota, domainQuota: settings.defaultDomainQuota };
}

export class PlatformSettingsService {
  /** The read in flight or done, so concurrent misses share one query. */
  private cached: { value: Promise<PlatformSettings>; expires: number } | null = null;

  constructor(
    private readonly repo: IPlatformSettingRepository,
    private readonly cfg: () => { ALLOW_PUBLIC_REGISTRATION: boolean } = getConfig,
  ) {}

  /** Read on every session, private-site request and email, so it is cached for {@link SETTINGS_CACHE_TTL_MS}. */
  async get(): Promise<PlatformSettings> {
    const now = Date.now();
    if (this.cached && now < this.cached.expires) return this.cached.value;
    const entry = { value: this.repo.get().then(toSettings), expires: now + SETTINGS_CACHE_TTL_MS };
    this.cached = entry;
    // A failed read is never reused; the next call tries again.
    entry.value.catch(() => {
      if (this.cached === entry) this.cached = null;
    });
    return entry.value;
  }

  /** Drops the cached read, so the next get() queries again. */
  clearCache(): void {
    this.cached = null;
  }

  async update(dto: UpdatePlatformSettingsDto): Promise<PlatformSettings> {
    const settings = toSettings(await this.repo.upsert(dto));
    this.clearCache(); // after the write, so a read that started before it is not served again
    clearProxyCache(); // the batches switch turns mentor access on and off
    return settings;
  }

  /**
   * Self-registration needs both switches. ALLOW_PUBLIC_REGISTRATION stays the
   * ceiling (emails are never verified, so opening sign-up is a security
   * decision for whoever controls the server); the admin setting can only
   * close it again, never open it.
   */
  async isSignupOpen(): Promise<boolean> {
    return this.cfg().ALLOW_PUBLIC_REGISTRATION && (await this.get()).signupOpen;
  }
}

export const platformSettingsService = new PlatformSettingsService(platformSettingRepository);
