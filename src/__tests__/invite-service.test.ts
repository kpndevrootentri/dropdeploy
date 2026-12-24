jest.mock('@/lib/config', () => ({ ...jest.requireActual('@/lib/config'), getConfig: () => ({ NEXT_PUBLIC_APP_URL: 'https://app.example.com' }) }));

import { InviteService, INVALID_INVITE_MESSAGE, INVITE_TTL_MS, hashInviteToken } from '@/services/invite/invite.service';
import type { IInviteRepository } from '@/repositories/invite.repository';
import type { IUserRepository } from '@/repositories/user.repository';
import type { OutgoingEmail } from '@/services/email';

interface Row { userId: string; tokenHash: string; expiresAt: Date; usedAt: Date | null; deliveredByEmail: boolean }

/** Mirrors InviteRepository: consume succeeds only for an unused, unexpired hash. */
function setup() {
  const rows: Row[] = [];
  const invites: IInviteRepository = {
    replaceUnused: async (data) => {
      rows.splice(0, rows.length, ...rows.filter((r) => r.userId !== data.userId || r.usedAt));
      rows.push({ ...data, usedAt: null, deliveredByEmail: false });
    },
    add: async (data) => {
      rows.push({ deliveredByEmail: false, ...data, usedAt: null });
    },
    markEmailed: async (tokenHash) => {
      for (const r of rows) if (r.tokenHash === tokenHash) r.deliveredByEmail = true;
    },
    isLive: async (tokenHash, now) => rows.some((r) => r.tokenHash === tokenHash && !r.usedAt && r.expiresAt > now),
    consume: async (tokenHash, now) => {
      const row = rows.find((r) => r.tokenHash === tokenHash && !r.usedAt && r.expiresAt > now);
      if (!row) return null;
      row.usedAt = now;
      return { userId: row.userId, deliveredByEmail: row.deliveredByEmail };
    },
  };
  const users = {
    setPassword: jest.fn(async () => ({})),
    findByEmail: jest.fn(async (email: string) => ({ id: 'u1', email, suspendedAt: null })),
  };
  const email = {
    send: jest.fn<Promise<boolean>, [OutgoingEmail]>(async () => true),
    canSendReset: jest.fn(async () => true),
  };
  const service = new InviteService(invites, users as unknown as IUserRepository, email);
  /** The raw token from the last email sent. */
  const emailedToken = (): string => /\/invite\/(\S+)/.exec(email.send.mock.calls.at(-1)![0].text)![1];
  return { service, rows, users, email, emailedToken };
}

describe('InviteService', () => {
  it('stores only a hash of the token, expiring in 7 days', async () => {
    const { service, rows } = setup();
    const token = await service.issue('u1');
    expect(rows).toHaveLength(1);
    expect(rows[0].tokenHash).toBe(hashInviteToken(token));
    expect(rows[0].tokenHash).not.toContain(token);
    expect(rows[0].expiresAt.getTime() - Date.now()).toBeGreaterThan(INVITE_TTL_MS - 5_000);
  });

  it('marks the email verified when a password is set from a forgot-password email', async () => {
    const { service, users, emailedToken } = setup();
    await service.requestReset('dev@entri.me');
    await service.accept(emailedToken(), 'chosen-password');
    expect(users.setPassword).toHaveBeenCalledWith('u1', expect.stringMatching(/^\$2[aby]\$/), false, { emailVerified: true });
  });

  it('marks the email verified for an invite link that was emailed, even if it was also shown to an admin', async () => {
    const { service, users } = setup();
    const token = await service.issue('u1');
    expect(await service.sendLink('dev@entri.me', token, 'invite')).toBe(true);
    await service.accept(token, 'chosen-password');
    expect(users.setPassword).toHaveBeenCalledWith('u1', expect.any(String), false, { emailVerified: true });
  });

  it('does not mark the email verified for a link that was only shown on screen, or whose email failed', async () => {
    const { service, users, email } = setup();
    const shown = await service.issue('u1');
    await service.accept(shown, 'chosen-password');
    email.send.mockResolvedValue(false);
    const failed = await service.issue('u2');
    expect(await service.sendLink('other@entri.me', failed, 'invite')).toBe(false);
    await service.accept(failed, 'chosen-password');
    expect(users.setPassword.mock.calls.map((c) => (c as unknown[])[3])).toEqual([{ emailVerified: false }, { emailVerified: false }]);
  });

  it('sets the password exactly once, then rejects the same link', async () => {
    const { service, users } = setup();
    const token = await service.issue('u1');
    await service.accept(token, 'chosen-password');
    expect(users.setPassword).toHaveBeenCalledTimes(1);
    expect(users.setPassword).toHaveBeenCalledWith('u1', expect.stringMatching(/^\$2[aby]\$/), false, { emailVerified: false });

    await expect(service.accept(token, 'another-password')).rejects.toThrow(INVALID_INVITE_MESSAGE);
    expect(users.setPassword).toHaveBeenCalledTimes(1);
  });

  it('a new link for the same user replaces the unused one', async () => {
    const { service, users } = setup();
    const first = await service.issue('u1');
    const second = await service.issue('u1');
    await expect(service.accept(first, 'chosen-password')).rejects.toThrow(INVALID_INVITE_MESSAGE);
    await service.accept(second, 'chosen-password');
    expect(users.setPassword).toHaveBeenCalledTimes(1);
  });

  it('rejects an expired link', async () => {
    const { service, rows, users } = setup();
    const token = await service.issue('u1');
    rows[0].expiresAt = new Date(Date.now() - 1000);
    await expect(service.accept(token, 'chosen-password')).rejects.toThrow(INVALID_INVITE_MESSAGE);
    expect(users.setPassword).not.toHaveBeenCalled();
  });

  it('answers unknown, expired and used links identically, so a link reveals nothing', async () => {
    const { service, rows } = setup();
    const used = await service.issue('u1');
    await service.accept(used, 'chosen-password');
    const expired = await service.issue('u2');
    rows[1].expiresAt = new Date(0);

    const messages = await Promise.all(
      ['not-a-real-token-at-all', expired, used].map((t) =>
        service.accept(t, 'chosen-password').then(() => 'accepted', (e: Error) => e.message),
      ),
    );
    expect(new Set(messages)).toEqual(new Set([INVALID_INVITE_MESSAGE]));
  });

  it('isLive is true for a fresh link and false for unknown, expired and used ones, without spending it', async () => {
    const { service, rows, users } = setup();
    const fresh = await service.issue('u1');
    const used = await service.issue('u2');
    await service.accept(used, 'chosen-password');
    const expired = await service.issue('u3');
    rows[2].expiresAt = new Date(Date.now() - 1000);

    expect(await service.isLive(fresh)).toBe(true);
    expect(await Promise.all(['not-a-real-token-at-all', expired, used].map((t) => service.isLive(t)))).toEqual([false, false, false]);
    await service.accept(fresh, 'chosen-password');
    expect(users.setPassword).toHaveBeenCalledTimes(2);
  });

  it('gives a dead link its own error code, for the page to offer a new link', async () => {
    const { service } = setup();
    await expect(service.accept('not-a-real-token-at-all', 'chosen-password')).rejects.toMatchObject({
      code: 'INVALID_LINK',
      statusCode: 400,
      message: INVALID_INVITE_MESSAGE,
    });
  });

  it('checks the link before hashing, so a junk token costs no bcrypt round', async () => {
    const { service } = setup();
    // The raw module, not an `import * as` namespace: the service reads `hash` through to it, and only it can be spied on.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const hash = jest.spyOn(require('bcryptjs') as { hash: () => Promise<string> }, 'hash');
    await expect(service.accept('not-a-real-token-at-all', 'chosen-password')).rejects.toThrow(INVALID_INVITE_MESSAGE);
    expect(hash).not.toHaveBeenCalled();
    hash.mockRestore();
  });

  it('lets only one of two simultaneous accepts through', async () => {
    const { service, users } = setup();
    const token = await service.issue('u1');
    const outcomes = await Promise.allSettled([service.accept(token, 'first-password'), service.accept(token, 'second-password')]);
    expect(outcomes.map((o) => o.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(users.setPassword).toHaveBeenCalledTimes(1);
  });

  it('rejects a short password without spending the link', async () => {
    const { service, rows } = setup();
    const token = await service.issue('u1');
    await expect(service.accept(token, 'short')).rejects.toThrow('at least 8');
    expect(rows[0].usedAt).toBeNull();
  });
});
