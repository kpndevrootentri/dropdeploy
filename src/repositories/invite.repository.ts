import { prisma } from '@/lib/prisma';

export interface IInviteRepository {
  /** Deletes the user's unused invites and stores this one, atomically, so only the newest link works. */
  replaceUnused(data: { userId: string; tokenHash: string; expiresAt: Date }): Promise<void>;
  /** Stores this link and keeps the user's other unused ones; setting a password revokes them all. */
  add(data: { userId: string; tokenHash: string; expiresAt: Date; deliveredByEmail?: boolean }): Promise<void>;
  /** Records that this link was emailed to the user. */
  markEmailed(tokenHash: string): Promise<void>;
  /** Whether the invite exists, is unused and has not expired. A read only: {@link consume} is the single-use guard. */
  isLive(tokenHash: string, now: Date): Promise<boolean>;
  /**
   * Marks an unused, unexpired invite as used and returns its user and whether
   * it was emailed, or null. One conditional update, so two simultaneous
   * accepts cannot both succeed.
   */
  consume(tokenHash: string, now: Date): Promise<{ userId: string; deliveredByEmail: boolean } | null>;
}

export class InviteRepository implements IInviteRepository {
  async replaceUnused(data: { userId: string; tokenHash: string; expiresAt: Date }): Promise<void> {
    await prisma.$transaction([
      prisma.inviteToken.deleteMany({ where: { userId: data.userId, usedAt: null } }),
      prisma.inviteToken.create({ data }),
    ]);
  }

  async add(data: { userId: string; tokenHash: string; expiresAt: Date; deliveredByEmail?: boolean }): Promise<void> {
    await prisma.inviteToken.create({ data });
  }

  async markEmailed(tokenHash: string): Promise<void> {
    await prisma.inviteToken.updateMany({ where: { tokenHash }, data: { deliveredByEmail: true } });
  }

  async isLive(tokenHash: string, now: Date): Promise<boolean> {
    const invite = await prisma.inviteToken.findFirst({
      where: { tokenHash, usedAt: null, expiresAt: { gt: now } },
      select: { id: true },
    });
    return invite !== null;
  }

  async consume(tokenHash: string, now: Date): Promise<{ userId: string; deliveredByEmail: boolean } | null> {
    const { count } = await prisma.inviteToken.updateMany({
      where: { tokenHash, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (count === 0) return null;
    return prisma.inviteToken.findUnique({ where: { tokenHash }, select: { userId: true, deliveredByEmail: true } });
  }
}

export const inviteRepository = new InviteRepository();
