import type { PlatformSetting, User } from '@prisma/client';
import {
  PlatformSettingsService,
  DEFAULT_PLATFORM_SETTINGS,
  SETTINGS_CACHE_TTL_MS,
} from '@/services/platform-settings/platform-settings.service';
import { CohortService } from '@/services/cohort/cohort.service';
import { updatePlatformSettingsSchema } from '@/validators/platform-settings.validator';
import { AuthService } from '@/services/auth/auth.service';
import type { IUserRepository } from '@/repositories/user.repository';
import type { IPlatformSettingRepository } from '@/repositories/platform-setting.repository';

const settingsRepo = (row: Partial<PlatformSetting> | null): IPlatformSettingRepository => ({
  get: async () => (row ? ({ id: 1, updatedAt: new Date(), ...DEFAULT_PLATFORM_SETTINGS, ...row } as PlatformSetting) : null),
  upsert: jest.fn(),
});

describe('PlatformSettingsService.isSignupOpen', () => {
  const open = (env: boolean, row: Partial<PlatformSetting> | null) =>
    new PlatformSettingsService(settingsRepo(row), () => ({ ALLOW_PUBLIC_REGISTRATION: env })).isSignupOpen();

  it('is closed when an admin closes it, even with the env flag on', async () => {
    await expect(open(true, { signupOpen: false })).resolves.toBe(false);
  });

  it('can never be opened by the admin setting while the env flag is off', async () => {
    await expect(open(false, { signupOpen: true })).resolves.toBe(false);
    await expect(open(false, null)).resolves.toBe(false);
  });

  it('is open only when both allow it', async () => {
    await expect(open(true, null)).resolves.toBe(true);
  });
});

describe('PlatformSettingsService.get cache', () => {
  const row = (data: Partial<PlatformSetting>) => ({ id: 1, updatedAt: new Date(), ...DEFAULT_PLATFORM_SETTINGS, ...data }) as PlatformSetting;
  const setup = () => {
    const repo = { get: jest.fn(async () => row({ bannerMessage: 'one' })), upsert: jest.fn(async (dto) => row(dto)) };
    return { repo, service: new PlatformSettingsService(repo) };
  };

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('reuses a read within the TTL', async () => {
    const { repo, service } = setup();
    await service.get();
    jest.advanceTimersByTime(SETTINGS_CACHE_TTL_MS - 1);
    await expect(service.get()).resolves.toMatchObject({ bannerMessage: 'one' });
    expect(repo.get).toHaveBeenCalledTimes(1);
  });

  it('reads again once the TTL has passed', async () => {
    const { repo, service } = setup();
    await service.get();
    repo.get.mockResolvedValue(row({ bannerMessage: 'two' }));
    jest.advanceTimersByTime(SETTINGS_CACHE_TTL_MS);
    await expect(service.get()).resolves.toMatchObject({ bannerMessage: 'two' });
    expect(repo.get).toHaveBeenCalledTimes(2);
  });

  it('serves the saved settings right after update()', async () => {
    const { repo, service } = setup();
    await service.get();
    await service.update({ bannerMessage: 'two' });
    repo.get.mockResolvedValue(row({ bannerMessage: 'two' }));
    await expect(service.get()).resolves.toMatchObject({ bannerMessage: 'two' });
    expect(repo.get).toHaveBeenCalledTimes(2);
  });

  it('does not keep a read that started before update()', async () => {
    const { repo, service } = setup();
    let finish!: (r: PlatformSetting) => void;
    repo.get.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const stale = service.get();
    await service.update({ bannerMessage: 'two' });
    finish(row({ bannerMessage: 'one' }));
    await stale;
    repo.get.mockResolvedValue(row({ bannerMessage: 'two' }));
    await expect(service.get()).resolves.toMatchObject({ bannerMessage: 'two' });
  });

  it('never caches a failed read', async () => {
    const { repo, service } = setup();
    repo.get.mockRejectedValueOnce(new Error('db down'));
    await expect(service.get()).rejects.toThrow('db down');
    await expect(service.get()).resolves.toMatchObject({ bannerMessage: 'one' });
    expect(repo.get).toHaveBeenCalledTimes(2);
  });

  it('shares one query between concurrent calls', async () => {
    const { repo, service } = setup();
    const results = await Promise.all([service.get(), service.get(), service.get()]);
    expect(results.map((s) => s.bannerMessage)).toEqual(['one', 'one', 'one']);
    expect(repo.get).toHaveBeenCalledTimes(1);
  });

  it('reads again after clearCache()', async () => {
    const { repo, service } = setup();
    await service.get();
    service.clearCache();
    await service.get();
    expect(repo.get).toHaveBeenCalledTimes(2);
  });

  it('lets a consumer see an admin change at once in the same process', async () => {
    const { repo, service } = setup();
    const cohorts = new CohortService({} as never, {} as never, {} as never, {} as never, {} as never, service);
    await expect(cohorts.isEnabled()).resolves.toBe(false);
    await service.update({ cohortsEnabled: true });
    repo.get.mockResolvedValue(row({ cohortsEnabled: true }));
    await expect(cohorts.isEnabled()).resolves.toBe(true);
  });
});

describe('updatePlatformSettingsSchema', () => {
  it('refuses a proxy-hit retention under 7 days', () => {
    expect(updatePlatformSettingsSchema.safeParse({ proxyHitRetentionDays: 6 }).success).toBe(false);
    expect(updatePlatformSettingsSchema.safeParse({ proxyHitRetentionDays: 7 }).success).toBe(true);
  });

  it('turns an empty banner into no banner', () => {
    expect(updatePlatformSettingsSchema.parse({ bannerMessage: '   ' })).toEqual({ bannerMessage: null });
  });
});

describe('AuthService.register', () => {
  it('gives new accounts the default quotas from the platform settings', async () => {
    const create = jest.fn(async (data: Partial<User>) => ({ id: 'u1', role: 'USER', tokenVersion: 0, mustResetPassword: false, ...data }) as User);
    const repo = { findByEmail: async () => null, create } as unknown as IUserRepository;
    const settings = { get: async () => ({ ...DEFAULT_PLATFORM_SETTINGS, defaultProjectQuota: 2, defaultDomainQuota: 0 }) };
    const auth = new AuthService(repo, { jwtSecret: 'x'.repeat(32), jwtExpiresIn: '1h' }, settings);

    await auth.register({ email: 'new@entri.me', password: 'long-enough' });

    expect(create).toHaveBeenCalledWith(expect.objectContaining({ projectQuota: 2, domainQuota: 0 }));
  });
});
