/**
 * Warns the admins before a disk fills up: on a single shared server a full
 * disk stops Postgres and every site. Run by the deployment worker, the only
 * process with the Docker socket, which it needs to find Docker's data directory.
 */

import type { StatsFs } from 'fs';
import { statfs as readStatfs } from 'fs/promises';
import type { Redis } from 'ioredis';
import { userRepository, type IUserRepository } from '@/repositories/user.repository';
import { dockerService, type DockerService } from '@/services/docker/docker.service';
import { emailService, type EmailService } from '@/services/email';
import { getConfig } from '@/lib/config';
import { createLogger } from '@/lib/logger';
import { getRedisConnection, withRedisTimeout } from '@/lib/redis';
import { sleep } from '@/lib/utils';

const log = createLogger('disk');

export const DISK_CHECK_INTERVAL_MS = 10 * 60 * 1000;
/** In Redis rather than in memory, so a worker restart does not send another email. */
const ALERT_KEY = 'disk-alert:emailed';
const ALERT_COOLDOWN_S = 24 * 60 * 60;
/** When no email went out (email off, quota used up, SES refused it), the next try comes after this instead. */
const RETRY_AFTER_S = 60 * 60;
/** Docker's client has no timeout of its own; a daemon that never answers would stall every later check. */
const DOCKER_TIMEOUT_MS = 10_000;
/** The SES sandbox sends one email a second. */
const EMAIL_GAP_MS = 1100;
const GB = 1024 ** 3;

type FsStats = Pick<StatsFs, 'bsize' | 'blocks' | 'bfree' | 'bavail' | 'files' | 'ffree'>;

export interface DiskUse {
  path: string;
  bytesPercent: number;
  inodesPercent: number;
  freeBytes: number;
}

function diskUse(path: string, s: FsStats): DiskUse {
  const used = s.blocks - s.bfree;
  return {
    path,
    // As df counts it: blocks reserved for root are neither used nor free to the app.
    bytesPercent: used + s.bavail ? (100 * used) / (used + s.bavail) : 0,
    // Filesystems without a fixed inode table (btrfs) report 0 inodes.
    inodesPercent: s.files ? (100 * (s.files - s.ffree)) / s.files : 0,
    freeBytes: s.bavail * s.bsize,
  };
}

const level = (d: DiskUse): number => Math.max(d.bytesPercent, d.inodesPercent);

export class DiskAlertService {
  private checking = false;
  /** Kept once read: a full disk can be what stops Docker answering, and its directory is still worth checking. */
  private dockerRootDir: string | null = null;

  constructor(
    private readonly statfs: (path: string) => Promise<FsStats> = readStatfs,
    private readonly docker: Pick<DockerService, 'getRootDir'> = dockerService,
    private readonly users: Pick<IUserRepository, 'findActiveAdminEmails'> = userRepository,
    private readonly email: Pick<EmailService, 'send'> = emailService,
    private readonly redis: () => Pick<Redis, 'set' | 'expire'> = getRedisConnection,
  ) {}

  /** Checks every disk that matters. A call while one is running returns at once. */
  async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const threshold = getConfig().DISK_ALERT_PERCENT;
      const full = (await this.disks()).filter((d) => level(d) >= threshold).sort((a, b) => level(b) - level(a));
      if (full.length === 0) return;
      log.error('Disk nearly full', { thresholdPercent: threshold, disks: full });
      await this.notifyAdmins(full[0], threshold);
    } finally {
      this.checking = false;
    }
  }

  /** Usage of the app's data directory, the app's own directory and Docker's, once per filesystem. */
  private async disks(): Promise<DiskUse[]> {
    const paths = [getConfig().STATIC_SERVE_DIR, process.cwd()];
    try {
      this.dockerRootDir ??= await withRedisTimeout(this.docker.getRootDir(), DOCKER_TIMEOUT_MS);
    } catch (err) {
      // A full disk can be what stopped Docker, so the other paths are still checked.
      log.warn("Could not read Docker's data directory", { error: String(err) });
    }
    if (this.dockerRootDir) paths.push(this.dockerRootDir);
    const seen = new Set<string>();
    const disks: DiskUse[] = [];
    for (const path of paths) {
      let stats: FsStats;
      try {
        stats = await this.statfs(path);
      } catch (err) {
        log.warn('Could not read disk usage', { path, error: String(err) });
        continue;
      }
      // Paths on one filesystem report the same numbers.
      const key = [stats.blocks, stats.bfree, stats.bavail, stats.files, stats.ffree].join(':');
      if (seen.has(key)) continue;
      seen.add(key);
      disks.push(diskUse(path, stats));
    }
    return disks;
  }

  /** At most one email a day, to every admin who is not suspended. */
  private async notifyAdmins(disk: DiskUse, threshold: number): Promise<void> {
    const admins = await this.users.findActiveAdminEmails();
    if (admins.length === 0) return;
    let claimed: 'OK' | null;
    try {
      // Claimed before sending, so attempts stay bounded: one a day, or one an hour while none gets through.
      claimed = await withRedisTimeout(this.redis().set(ALERT_KEY, '1', 'EX', ALERT_COOLDOWN_S, 'NX'));
    } catch (err) {
      log.error('Could not check the disk alert cooldown; no email sent', { error: String(err) });
      return;
    }
    if (claimed !== 'OK') return;

    const { NEXT_PUBLIC_APP_URL } = getConfig();
    const dashboard = `${NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '') ?? ''}/dashboard/admin/system`;
    const subject = `The server's disk is ${Math.round(level(disk))}% full`;
    const text =
      `The disk holding ${disk.path} is ${Math.round(disk.bytesPercent)}% full, with ` +
      `${(disk.freeBytes / GB).toFixed(1)} GB free. ${Math.round(disk.inodesPercent)}% of its inodes are used.\n\n` +
      `Alerts start at ${threshold}% (DISK_ALERT_PERCENT). A full disk stops Postgres and every site.\n\n` +
      `See what is using it on the admin System page:\n${dashboard}\n\n` +
      `You get at most one of these emails a day.\n`;
    let hasSent = false;
    for (const [i, to] of admins.entries()) {
      if (i > 0) await sleep(EMAIL_GAP_MS);
      if (await this.email.send({ to, kind: 'disk', subject, text })) hasSent = true;
    }
    if (hasSent) return;
    // A failed send would otherwise leave the admins unwarned for a day while the disk fills.
    await withRedisTimeout(this.redis().expire(ALERT_KEY, RETRY_AFTER_S)).catch((err: unknown) => {
      log.warn('Could not shorten the disk alert cooldown', { error: String(err) });
    });
  }
}

export const diskAlertService = new DiskAlertService();
