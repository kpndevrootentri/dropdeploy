import type { Prisma, User, UserRole } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { ConflictError } from '@/lib/errors';

/** An invite link's stored half: the token's hash and when it stops working. */
export interface NewInvite {
  tokenHash: string;
  expiresAt: Date;
}

/** Starting quotas for a new account; the schema defaults apply when omitted. */
export interface NewUserQuotas {
  projectQuota: number;
  domainQuota: number;
}

export type NewUserData = {
  email: string;
  passwordHash: string;
  name?: string;
  role?: UserRole;
  mustResetPassword?: boolean;
  invite?: NewInvite;
} & Partial<NewUserQuotas>;

export interface IUserRepository {
  findById(id: string): Promise<User | null>;
  findByEmail(email: string): Promise<User | null>;
  findAll(): Promise<User[]>;
  /** Emails of the admins (CONTRIBUTORs) who are not suspended. */
  findActiveAdminEmails(): Promise<string[]>;
  /** With `invite`, the user and their invite are written together or not at all. */
  create(data: NewUserData): Promise<User>;
  /**
   * Creates USER accounts that must reset their password, each with its
   * invite, in one transaction; skips emails already registered. Returns the
   * accounts created. `tx`, when given, runs the writes inside that transaction instead.
   */
  createMany(
    invited: (NewInvite & { email: string })[],
    passwordHash: string,
    quotas?: NewUserQuotas,
    tx?: Prisma.TransactionClient,
  ): Promise<{ id: string; email: string }[]>;
  /** `tx`, when given, runs the write inside that transaction (see AdminService's last-admin lock). */
  updateRole(id: string, role: UserRole, tx?: Prisma.TransactionClient): Promise<User>;
  updateQuota(id: string, quota: number): Promise<User>;
  /** Custom domains the user may claim across all their projects. */
  updateDomainQuota(id: string, quota: number): Promise<User>;
  setPassword(id: string, passwordHash: string, mustResetPassword?: boolean, opts?: { emailVerified?: boolean }): Promise<User>;
  /** Swaps `oldHash` for a costlier hash of the same password, keeping every session (unlike setPassword). No-op if the hash changed meanwhile. */
  upgradePasswordHash(id: string, oldHash: string, newHash: string): Promise<void>;
  /** Suspends or reinstates the user; both revoke every outstanding session. */
  setSuspended(id: string, suspended: boolean, tx?: Prisma.TransactionClient): Promise<User>;
  /** Signs the user out of every browser and CLI, and revokes their API tokens. */
  revokeSessions(id: string): Promise<void>;
  delete(id: string, tx?: Prisma.TransactionClient): Promise<void>;
  /** Sets the database handle only if none is set yet; false when one already is. Throws ConflictError if another user has it. */
  claimDbHandle(id: string, handle: string): Promise<boolean>;
  releaseDbHandle(id: string): Promise<void>;
  /** Hub profile fields (name, handle, bio, consents). Throws ConflictError if another user has the handle. */
  updateProfile(id: string, data: Prisma.UserUpdateInput): Promise<User>;
  /** Whether someone other than `exceptUserId` has this portfolio handle. */
  isHandleTaken(handle: string, exceptUserId: string): Promise<boolean>;
  /** Whether the dashboard product tour has been offered and answered. */
  isTourSeen(id: string): Promise<boolean>;
  /** Declined, skipped and completed all count; replays keep the first timestamp. */
  markTourSeen(id: string): Promise<void>;
  /** Whether the welcome modal has been shown and closed. */
  isWelcomeSeen(id: string): Promise<boolean>;
  markWelcomeSeen(id: string): Promise<void>;
}

export class UserRepository implements IUserRepository {
  async findById(id: string): Promise<User | null> {
    return prisma.user.findUnique({ where: { id } });
  }

  async findByEmail(email: string): Promise<User | null> {
    return prisma.user.findUnique({ where: { email: email.toLowerCase() } });
  }

  async findAll(): Promise<User[]> {
    return prisma.user.findMany({ orderBy: { createdAt: 'asc' } });
  }

  async findActiveAdminEmails(): Promise<string[]> {
    const admins = await prisma.user.findMany({ where: { role: 'CONTRIBUTOR', suspendedAt: null }, select: { email: true } });
    return admins.map((a) => a.email);
  }

  async create(data: NewUserData): Promise<User> {
    // A nested create runs in one transaction.
    return prisma.user.create({
      data: {
        email: data.email.toLowerCase(),
        passwordHash: data.passwordHash,
        ...(data.name ? { name: data.name } : {}),
        ...(data.role ? { role: data.role } : {}),
        ...(data.mustResetPassword !== undefined ? { mustResetPassword: data.mustResetPassword } : {}),
        ...(data.projectQuota !== undefined ? { projectQuota: data.projectQuota } : {}),
        ...(data.domainQuota !== undefined ? { domainQuota: data.domainQuota } : {}),
        ...(data.invite ? { inviteTokens: { create: data.invite } } : {}),
      },
    });
  }

  async createMany(
    invited: (NewInvite & { email: string })[],
    passwordHash: string,
    quotas?: NewUserQuotas,
    tx?: Prisma.TransactionClient,
  ): Promise<{ id: string; email: string }[]> {
    const invites = new Map(invited.map((i) => [i.email.toLowerCase(), i]));
    const write = async (db: Prisma.TransactionClient): Promise<{ id: string; email: string }[]> => {
      const users = await db.user.createManyAndReturn({
        data: [...invites.keys()].map((email) => ({ email, passwordHash, mustResetPassword: true, ...quotas })),
        skipDuplicates: true,
        select: { id: true, email: true },
      });
      await db.inviteToken.createMany({
        data: users.map((u) => ({ userId: u.id, tokenHash: invites.get(u.email)!.tokenHash, expiresAt: invites.get(u.email)!.expiresAt })),
      });
      return users;
    };
    return tx ? write(tx) : prisma.$transaction(write);
  }

  /** Also revokes the user's sessions, so a demotion takes effect at once. */
  async updateRole(id: string, role: UserRole, tx: Prisma.TransactionClient = prisma): Promise<User> {
    return tx.user.update({ where: { id }, data: { role, tokenVersion: { increment: 1 } } });
  }

  async updateQuota(id: string, quota: number): Promise<User> {
    return prisma.user.update({ where: { id }, data: { projectQuota: quota } });
  }

  async updateDomainQuota(id: string, quota: number): Promise<User> {
    return prisma.user.update({ where: { id }, data: { domainQuota: quota } });
  }

  /**
   * Also revokes every outstanding session, CLI token, API token and unused
   * invite link — a stolen token or a mis-sent link must not outlive the
   * password change meant to lock its holder out. Accepting an invite marks it
   * used first, so that one is kept as a record. emailVerified records that the
   * user reached this through a link sent to their address.
   */
  async setPassword(id: string, passwordHash: string, mustResetPassword = false, opts: { emailVerified?: boolean } = {}): Promise<User> {
    const [user] = await prisma.$transaction([
      prisma.user.update({
        where: { id },
        data: {
          passwordHash,
          mustResetPassword,
          tokenVersion: { increment: 1 },
          ...(opts.emailVerified ? { emailVerifiedAt: new Date() } : {}),
        },
      }),
      prisma.inviteToken.deleteMany({ where: { userId: id, usedAt: null } }),
      prisma.apiToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
    return user;
  }

  async upgradePasswordHash(id: string, oldHash: string, newHash: string): Promise<void> {
    // Matching on the old hash keeps a password changed since the login from being overwritten.
    await prisma.user.updateMany({ where: { id, passwordHash: oldHash }, data: { passwordHash: newHash } });
  }

  async setSuspended(id: string, suspended: boolean, tx?: Prisma.TransactionClient): Promise<User> {
    if (!tx) return prisma.$transaction((client) => this.setSuspended(id, suspended, client));
    const user = await tx.user.update({
      where: { id },
      data: { suspendedAt: suspended ? new Date() : null, tokenVersion: { increment: 1 } },
    });
    // Revoked, not just blocked, so reinstating the user does not bring their tokens back.
    if (suspended) {
      await tx.apiToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
    }
    return user;
  }

  async revokeSessions(id: string): Promise<void> {
    // API tokens are not tied to tokenVersion, so they are revoked explicitly.
    await prisma.$transaction([
      prisma.user.update({ where: { id }, data: { tokenVersion: { increment: 1 } } }),
      prisma.apiToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
  }

  async delete(id: string, tx: Prisma.TransactionClient = prisma): Promise<void> {
    await tx.user.delete({ where: { id } });
  }

  async claimDbHandle(id: string, handle: string): Promise<boolean> {
    try {
      const { count } = await prisma.user.updateMany({ where: { id, dbHandle: null }, data: { dbHandle: handle } });
      return count === 1;
    } catch (err) {
      if ((err as { code?: string })?.code === 'P2002') throw new ConflictError('That handle is taken. Pick another.');
      throw err;
    }
  }

  async releaseDbHandle(id: string): Promise<void> {
    await prisma.user.updateMany({ where: { id }, data: { dbHandle: null } });
  }

  async updateProfile(id: string, data: Prisma.UserUpdateInput): Promise<User> {
    try {
      return await prisma.user.update({ where: { id }, data });
    } catch (err) {
      if ((err as { code?: string })?.code === 'P2002') throw new ConflictError('That address is taken. Pick another.');
      throw err;
    }
  }

  async isHandleTaken(handle: string, exceptUserId: string): Promise<boolean> {
    return (await prisma.user.count({ where: { handle, id: { not: exceptUserId } } })) > 0;
  }

  async isTourSeen(id: string): Promise<boolean> {
    const user = await prisma.user.findUnique({ where: { id }, select: { tourSeenAt: true } });
    return user?.tourSeenAt != null;
  }

  /** One conditional update: keeps the first timestamp, and two calls cannot race. */
  async markTourSeen(id: string): Promise<void> {
    await prisma.user.updateMany({ where: { id, tourSeenAt: null }, data: { tourSeenAt: new Date() } });
  }

  async isWelcomeSeen(id: string): Promise<boolean> {
    const user = await prisma.user.findUnique({ where: { id }, select: { welcomeSeenAt: true } });
    return user?.welcomeSeenAt != null;
  }

  /** Same conditional update as markTourSeen. */
  async markWelcomeSeen(id: string): Promise<void> {
    await prisma.user.updateMany({ where: { id, welcomeSeenAt: null }, data: { welcomeSeenAt: new Date() } });
  }
}

export const userRepository = new UserRepository();
