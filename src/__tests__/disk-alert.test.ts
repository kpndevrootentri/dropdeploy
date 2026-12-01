const mockLogError = jest.fn();
jest.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: (...args: unknown[]) => mockLogError(...args) }),
}));
const mockFindManyUsers = jest.fn();
jest.mock('@/lib/prisma', () => ({ prisma: { user: { findMany: (...args: unknown[]) => mockFindManyUsers(...args) } } }));
jest.mock('@/lib/utils', () => ({ ...jest.requireActual('@/lib/utils'), sleep: async () => {} }));

process.env.NEXT_PUBLIC_APP_URL = 'https://dash.test/';
process.env.STATIC_SERVE_DIR = '/srv/static-sites';

/* eslint-disable @typescript-eslint/no-require-imports */
const { DiskAlertService } = require('@/services/health/disk-alert.service');
const { UserRepository } = require('@/repositories/user.repository');
/* eslint-enable @typescript-eslint/no-require-imports */
import type { OutgoingEmail } from '@/services/email';

const GB = 1024 ** 3;
const DATA = '/srv/static-sites';
const APP = process.cwd();
const DOCKER = '/var/lib/docker';
const SYSTEM_PAGE = 'https://dash.test/dashboard/admin/system';

/** A 100 GB filesystem with `usedPct` of its space and `inodePct` of its million inodes used. */
function disk(usedPct: number, inodePct = 10) {
  const blocks = (100 * GB) / 4096;
  const bfree = Math.round(blocks * (1 - usedPct / 100));
  return { bsize: 4096, blocks, bfree, bavail: bfree, files: 1_000_000, ffree: 1_000_000 * (1 - inodePct / 100) };
}

type Stats = ReturnType<typeof disk>;

function setup({
  disks = {} as Record<string, Stats>,
  rootDir = DOCKER as string | Error,
  admins = ['admin@entri.me'],
  set = async (): Promise<'OK' | null> => 'OK',
  users = undefined as unknown,
} = {}) {
  const statfs = jest.fn(async (path: string) => {
    if (!disks[path]) throw new Error(`ENOENT: ${path}`);
    return disks[path];
  });
  const docker = { getRootDir: jest.fn(async () => { if (rootDir instanceof Error) throw rootDir; return rootDir; }) };
  const adminLookup = users ?? { findActiveAdminEmails: jest.fn(async () => admins) };
  const email = { send: jest.fn<Promise<boolean>, [OutgoingEmail]>(async () => true) };
  const redisSet = jest.fn(set);
  const redisExpire = jest.fn(async () => 1);
  const service = new DiskAlertService(statfs, docker, adminLookup, email, () => ({ set: redisSet, expire: redisExpire }));
  return { service, statfs, docker, email, redisSet, redisExpire };
}

beforeEach(() => {
  mockLogError.mockClear();
  mockFindManyUsers.mockReset();
});

describe('DiskAlertService.check', () => {
  it('stays quiet while every disk is under the threshold', async () => {
    const half = disk(50, 50);
    const { service, statfs, email, redisSet } = setup({ disks: { [DATA]: half, [APP]: half, [DOCKER]: disk(84, 84) } });
    await service.check();
    expect(statfs.mock.calls.map(([p]) => p)).toEqual([DATA, APP, DOCKER]);
    expect(mockLogError).not.toHaveBeenCalled();
    expect(redisSet).not.toHaveBeenCalled();
    expect(email.send).not.toHaveBeenCalled();
  });

  it('alerts at the threshold on space used, naming the fullest disk', async () => {
    const { service, email, redisSet, redisExpire } = setup({ disks: { [DATA]: disk(85), [APP]: disk(85), [DOCKER]: disk(90) } });
    await service.check();
    expect(mockLogError).toHaveBeenCalledWith('Disk nearly full', expect.objectContaining({ thresholdPercent: 85 }));
    expect(redisSet).toHaveBeenCalledWith('disk-alert:emailed', '1', 'EX', 86_400, 'NX');
    expect(email.send).toHaveBeenCalledTimes(1);
    const sent = email.send.mock.calls[0][0];
    expect(sent).toMatchObject({ to: 'admin@entri.me', kind: 'disk', subject: "The server's disk is 90% full" });
    expect(sent.text).toContain(`The disk holding ${DOCKER} is 90% full, with 10.0 GB free. 10% of its inodes are used.`);
    expect(sent.text).toContain(SYSTEM_PAGE);
    expect(redisExpire).not.toHaveBeenCalled();
  });

  it('tries again in an hour, not a day, when no email went out', async () => {
    const { service, email, redisExpire } = setup({ disks: { [DATA]: disk(95) }, admins: ['one@entri.me', 'two@entri.me'] });
    email.send.mockResolvedValue(false);
    await service.check();
    expect(email.send).toHaveBeenCalledTimes(2);
    expect(redisExpire).toHaveBeenCalledWith('disk-alert:emailed', 3_600);
  });

  it('keeps the daily cooldown when one admin got the email', async () => {
    const { service, email, redisExpire } = setup({ disks: { [DATA]: disk(95) }, admins: ['one@entri.me', 'two@entri.me'] });
    email.send.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await service.check();
    expect(redisExpire).not.toHaveBeenCalled();
  });

  it('alerts on inodes used while space is still free', async () => {
    const { service, email } = setup({ disks: { [DATA]: disk(40, 95) } });
    await service.check();
    expect(mockLogError).toHaveBeenCalledWith('Disk nearly full', expect.anything());
    const sent = email.send.mock.calls[0][0];
    expect(sent.subject).toBe("The server's disk is 95% full");
    expect(sent.text).toContain(`The disk holding ${DATA} is 40% full, with 60.0 GB free. 95% of its inodes are used.`);
  });

  it('logs every time but sends no email while the daily cooldown key is set', async () => {
    const { service, email } = setup({ disks: { [DATA]: disk(95) }, set: async () => null });
    await service.check();
    await service.check();
    expect(mockLogError).toHaveBeenCalledTimes(2);
    expect(email.send).not.toHaveBeenCalled();
  });

  it('skips the email without throwing when Redis fails', async () => {
    const { service, email } = setup({ disks: { [DATA]: disk(95) }, set: async () => { throw new Error('ECONNREFUSED'); } });
    await expect(service.check()).resolves.toBeUndefined();
    expect(mockLogError).toHaveBeenCalledWith('Could not check the disk alert cooldown; no email sent', { error: 'Error: ECONNREFUSED' });
    expect(email.send).not.toHaveBeenCalled();
  });

  it('emails only admins who are not suspended', async () => {
    mockFindManyUsers.mockResolvedValue([{ email: 'one@entri.me' }, { email: 'two@entri.me' }]);
    const { service, email } = setup({ disks: { [DATA]: disk(95) }, users: new UserRepository() });
    await service.check();
    expect(mockFindManyUsers).toHaveBeenCalledWith({ where: { role: 'CONTRIBUTOR', suspendedAt: null }, select: { email: true } });
    expect(email.send.mock.calls.map(([e]) => e.to)).toEqual(['one@entri.me', 'two@entri.me']);
  });

  it('counts two paths on the same filesystem once', async () => {
    const shared = disk(92);
    const { service } = setup({ disks: { [DATA]: shared, [APP]: { ...shared }, [DOCKER]: disk(88) } });
    await service.check();
    const { disks } = mockLogError.mock.calls[0][1];
    expect(disks.map((d: { path: string }) => d.path)).toEqual([DATA, DOCKER]);
  });

  it("still checks the other disks when Docker's data directory cannot be read", async () => {
    const { service, statfs, email } = setup({ disks: { [DATA]: disk(95) }, rootDir: new Error('daemon down') });
    await service.check();
    expect(statfs.mock.calls.map(([p]) => p)).toEqual([DATA, APP]);
    expect(email.send).toHaveBeenCalledTimes(1);
  });

  it('gives up on a Docker that never answers, and checks again next time', async () => {
    jest.useFakeTimers();
    try {
      const { service, statfs, docker } = setup({ disks: { [DATA]: disk(50) } });
      docker.getRootDir.mockReturnValueOnce(new Promise(() => {}));
      const first = service.check();
      await jest.advanceTimersByTimeAsync(10_000);
      await first;
      expect(statfs.mock.calls.map(([p]) => p)).toEqual([DATA, APP]);
      await service.check();
      expect(statfs).toHaveBeenCalledTimes(5);
    } finally {
      jest.useRealTimers();
    }
  });

  it("keeps checking Docker's directory once read, even when Docker stops answering", async () => {
    const { service, statfs, docker } = setup({ disks: { [DOCKER]: disk(50) } });
    await service.check();
    docker.getRootDir.mockRejectedValue(new Error('daemon down'));
    await service.check();
    expect(docker.getRootDir).toHaveBeenCalledTimes(1);
    expect(statfs.mock.calls.filter(([p]) => p === DOCKER)).toHaveLength(2);
  });
});
