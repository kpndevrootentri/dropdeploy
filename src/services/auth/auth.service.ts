import * as bcrypt from 'bcryptjs';
import * as jose from 'jose';
import { createHmac, randomUUID } from 'crypto';
import { userRepository, type IUserRepository } from '@/repositories/user.repository';
import { UnauthorizedError, ConflictError, ValidationError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { getConfig } from '@/lib/config';
import type { RegisterDto, LoginDto } from '@/validators/auth.validator';
import type { User } from '@prisma/client';
import { platformSettingsService, type PlatformSettingsService } from '@/services/platform-settings/platform-settings.service';
import { redisRevokedSessions, type IRevokedSessionStore } from '@/lib/revoked-sessions';
import { createLogger } from '@/lib/logger';
import { clearProxyCache } from '@/lib/proxy-cache';

const log = createLogger('auth');

/** bcrypt cost for new hashes. Older, cheaper hashes still verify and are upgraded on the next successful login. */
export const SALT_ROUNDS = 12;

/** How long an admin's "view as user" session lasts. Deliberately short. */
export const IMPERSONATION_TTL_SECONDS = 30 * 60;

/** Compared against when no account matches, so login takes the same time for every email. bcrypt of a random string at SALT_ROUNDS. */
export const DUMMY_HASH = '$2a$12$MInJmxPlI.GEhHjdXRytw./uzAASt5tOZMeXpDXPFsm6KZbaTz8C2';

export interface AuthTokens {
  accessToken: string;
  expiresIn: string;
}

export interface JwtPayload {
  sub: string;
  email: string;
  role: string;
  mustResetPassword: boolean;
  /** `User.tokenVersion` at issue time. Absent on tokens issued before revocation existed. */
  tokenVersion: number;
  /** Set on a "view as user" token: the admin viewing. */
  impersonatorId?: string;
  /** The admin's `tokenVersion` at issue time, so signing them out everywhere ends the view too. */
  impersonatorTokenVersion?: number;
  /** Random id of this one session, so logout can revoke it alone. Absent on tokens issued before logout revoked anything. */
  jti?: string;
  iat: number;
  exp: number;
}

/** The authenticated user, read fresh from the database. */
export interface SessionUser {
  userId: string;
  email: string;
  role: string;
  mustResetPassword: boolean;
  /** Set while an admin views the dashboard as this user; the session is then read-only. */
  impersonatorId?: string;
}

export interface AuthServiceConfig {
  jwtSecret: string;
  jwtExpiresIn: string;
}

export class AuthService {
  constructor(
    private readonly userRepo: IUserRepository,
    private readonly config: AuthServiceConfig,
    private readonly settings: Pick<PlatformSettingsService, 'get'> = platformSettingsService,
    private readonly revokedSessions: IRevokedSessionStore = redisRevokedSessions,
  ) {}

  /**
   * Registers a new user. Throws if email already exists.
   */
  async register(dto: RegisterDto): Promise<{ userId: string; tokens: AuthTokens }> {
    const existing = await this.userRepo.findByEmail(dto.email);
    if (existing) {
      throw new ConflictError('Email already registered');
    }
    const passwordHash = await bcrypt.hash(dto.password, SALT_ROUNDS);
    const { defaultProjectQuota, defaultDomainQuota } = await this.settings.get();
    const user = await this.userRepo.create({
      email: dto.email,
      name: dto.name,
      passwordHash,
      projectQuota: defaultProjectQuota,
      domainQuota: defaultDomainQuota,
    });
    const tokens = await this.issueTokens(user);
    return { userId: user.id, tokens };
  }

  /**
   * Authenticates user and returns tokens.
   */
  async login(dto: LoginDto): Promise<{ userId: string; tokens: AuthTokens }> {
    const user = await this.userRepo.findByEmail(dto.email);
    const valid = await bcrypt.compare(dto.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !valid) {
      throw new UnauthorizedError('Invalid email or password');
    }
    // A cheaper hash compares faster, so bring it up to SALT_ROUNDS to keep every login equally slow.
    if (bcrypt.getRounds(user.passwordHash) < SALT_ROUNDS) {
      try {
        await this.userRepo.upgradePasswordHash(user.id, user.passwordHash, await bcrypt.hash(dto.password, SALT_ROUNDS));
      } catch (err) {
        log.warn('Password hash upgrade failed; will retry on the next login', { userId: user.id, error: String(err) });
      }
    }
    // Checked after the password so the suspension is only revealed to the account holder.
    if (user.suspendedAt) {
      throw new ForbiddenError('This account has been suspended. Contact an admin.');
    }
    const tokens = await this.issueTokens(user);
    return { userId: user.id, tokens };
  }

  /**
   * Resets the user's password and returns fresh tokens with mustResetPassword: false.
   */
  async resetPassword(userId: string, newPassword: string): Promise<AuthTokens> {
    if (newPassword.length < 8) {
      throw new ValidationError('Password must be at least 8 characters');
    }
    const hash = await bcrypt.hash(newPassword, SALT_ROUNDS);
    const user = await this.userRepo.findById(userId);
    if (!user) {
      throw new UnauthorizedError('User not found');
    }
    // Revokes every other session; the caller gets a fresh token for this one.
    const updated = await this.userRepo.setPassword(userId, hash);
    clearProxyCache();
    return this.issueTokens(updated);
  }

  /**
   * Changes a signed-in user's password. Unlike {@link resetPassword} this
   * requires the current one, so a session alone — which a forged cross-site
   * request carries — is not enough to take over the account.
   */
  async changePassword(userId: string, currentPassword: string, newPassword: string): Promise<AuthTokens> {
    await this.confirmPassword(userId, currentPassword);
    return this.resetPassword(userId, newPassword);
  }

  /**
   * Throws unless `password` is the user's current password. For actions a stolen
   * session must not be able to take alone: `confirmPassword('u1', 'wrong')` → ValidationError.
   */
  async confirmPassword(userId: string, password: string): Promise<void> {
    const user = await this.userRepo.findById(userId);
    if (!user) {
      throw new UnauthorizedError('User not found');
    }
    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      throw new ValidationError('Current password is incorrect');
    }
  }

  /**
   * Verifies JWT and returns payload. Throws UnauthorizedError if invalid.
   */
  async verifyToken(token: string): Promise<JwtPayload> {
    return this.readToken(token, this.sessionKey());
  }

  private async readToken(token: string, key: Uint8Array): Promise<JwtPayload> {
    try {
      const { payload } = await jose.jwtVerify(token, key, { algorithms: ['HS256'] });
      const sub = payload.sub as string;
      const email = payload.email as string;
      const role = (payload.role as string) ?? 'USER';
      const mustResetPassword = (payload.mustResetPassword as boolean) ?? false;
      const tokenVersion = typeof payload.tv === 'number' ? payload.tv : 0;
      const impersonatorId = typeof payload.imp === 'string' ? payload.imp : undefined;
      const impersonatorTokenVersion = typeof payload.itv === 'number' ? payload.itv : undefined;
      if (!sub || !email) {
        throw new UnauthorizedError('Invalid token payload');
      }
      return {
        sub,
        email,
        role,
        mustResetPassword,
        tokenVersion,
        impersonatorId,
        impersonatorTokenVersion,
        jti: typeof payload.jti === 'string' ? payload.jti : undefined,
        iat: (payload.iat as number) ?? 0,
        exp: (payload.exp as number) ?? 0,
      };
    } catch {
      throw new UnauthorizedError('Invalid or expired token');
    }
  }

  /**
   * Verifies a token *and* that it has not been revoked, returning the user as
   * the database has them now. Use this, not {@link verifyToken}, for anything
   * that authorises a request: the JWT alone would keep a deleted user, a
   * demoted admin or a stolen token working until it expires.
   */
  async verifySession(token: string): Promise<SessionUser> {
    return this.activeSession(await this.verifyToken(token));
  }

  /**
   * {@link verifySession} for a site-view token (the private-URL gate's cookie):
   * the same revocation checks, but only a token signed with the site key passes.
   */
  async verifySiteSession(token: string): Promise<SessionUser> {
    return this.activeSession(await this.readToken(token, this.siteKey()));
  }

  /**
   * The site-view token for a session token we issued: the same claims and
   * expiry, signed with the site key. `siteTokenFor(sessionJwt)` → a JWT that
   * only {@link verifySiteSession} accepts.
   */
  async siteTokenFor(sessionToken: string): Promise<string> {
    const { payload } = await jose.jwtVerify(sessionToken, this.sessionKey(), { algorithms: ['HS256'] });
    return new jose.SignJWT(payload).setProtectedHeader({ alg: 'HS256' }).sign(this.siteKey());
  }

  /**
   * Signs this one session out for good: the token, and the site-view token made
   * from it, stop verifying now instead of at expiry. The user's other sessions
   * stay signed in. Never throws, so logout always gets to clear the cookies.
   */
  async revokeSession(token: string | undefined): Promise<void> {
    const payload = token ? await this.verifyToken(token).catch(() => null) : null;
    const ttl = payload ? payload.exp - Math.floor(Date.now() / 1000) : 0;
    // A token issued before this has no jti and stays valid until it expires.
    if (!payload?.jti || ttl <= 0) return;
    try {
      await this.revokedSessions.add(payload.jti, ttl);
      clearProxyCache();
    } catch (err) {
      log.error('Could not record a signed-out session; its token works until it expires', { userId: payload.sub, error: String(err) });
    }
  }

  private async isRevoked(jti: string | undefined): Promise<boolean> {
    if (!jti) return false;
    try {
      return await this.revokedSessions.has(jti);
    } catch (err) {
      // Fail open: Redis also runs the deploy queue, so an outage degrades the platform anyway; locking everyone out would be worse.
      log.error('Revoked-session check failed; accepting the token', { error: String(err) });
      return false;
    }
  }

  private async activeSession(payload: JwtPayload): Promise<SessionUser> {
    if (await this.isRevoked(payload.jti)) {
      throw new UnauthorizedError('Session has been revoked');
    }
    const user = await this.userRepo.findById(payload.sub);
    // Suspension also bumps tokenVersion; checking suspendedAt as well keeps a
    // suspended account locked out even if a token is somehow issued later.
    if (!user || user.tokenVersion !== payload.tokenVersion || user.suspendedAt) {
      throw new UnauthorizedError('Session has been revoked');
    }
    if (payload.impersonatorId) {
      const admin = await this.userRepo.findById(payload.impersonatorId);
      // The view ends the moment the admin loses the role or signs out everywhere, or the user becomes an admin.
      if (
        !admin ||
        admin.role !== 'CONTRIBUTOR' ||
        admin.tokenVersion !== payload.impersonatorTokenVersion ||
        user.role === 'CONTRIBUTOR'
      ) {
        throw new UnauthorizedError('Session has been revoked');
      }
      // Every write is refused while viewing, so the user's pending reset must not trap the admin on that page.
      return { userId: user.id, email: user.email, role: user.role, mustResetPassword: false, impersonatorId: admin.id };
    }
    return {
      userId: user.id,
      email: user.email,
      role: user.role,
      mustResetPassword: user.mustResetPassword,
    };
  }

  /**
   * A short "view as user" session for an admin: the user's identity plus the
   * admin's id. Every request on it is read-only (see `impersonationBlockReason`).
   * Admins can never view as another admin, or as themselves.
   */
  async impersonate(adminId: string, targetId: string): Promise<{ accessToken: string; target: { id: string; email: string } }> {
    if (adminId === targetId) throw new ValidationError('You cannot view as yourself');
    const [admin, target] = await Promise.all([this.userRepo.findById(adminId), this.userRepo.findById(targetId)]);
    if (!admin || admin.role !== 'CONTRIBUTOR') throw new ForbiddenError('Contributor access required');
    if (!target) throw new NotFoundError('User');
    if (target.role === 'CONTRIBUTOR') throw new ForbiddenError('You cannot view as another admin');
    const accessToken = await this.sign(
      {
        sub: target.id,
        email: target.email,
        role: target.role,
        mustResetPassword: false,
        tv: target.tokenVersion,
        imp: admin.id,
        itv: admin.tokenVersion,
      },
      `${IMPERSONATION_TTL_SECONDS}s`,
    );
    return { accessToken, target: { id: target.id, email: target.email } };
  }

  private async issueTokens(user: Pick<User, 'id' | 'email' | 'role' | 'mustResetPassword' | 'tokenVersion'>): Promise<AuthTokens> {
    const token = await this.sign(
      {
        sub: user.id,
        email: user.email,
        role: user.role,
        mustResetPassword: user.mustResetPassword,
        tv: user.tokenVersion,
      },
      this.config.jwtExpiresIn,
    );
    return { accessToken: token, expiresIn: this.config.jwtExpiresIn };
  }

  private async sign(claims: jose.JWTPayload, expiresIn: string): Promise<string> {
    return new jose.SignJWT(claims)
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setJti(randomUUID())
      .setExpirationTime(expiresIn)
      .sign(this.sessionKey());
  }

  /** Signs dashboard sessions and Bearer login tokens. */
  private sessionKey(): Uint8Array {
    if (!this.config.jwtSecret) {
      throw new ValidationError('JWT_SECRET not configured');
    }
    return new TextEncoder().encode(this.config.jwtSecret);
  }

  /**
   * Signs site-view tokens. Derived from JWT_SECRET for this one purpose, so a
   * site-view token never verifies as a session and a session never as one.
   */
  private siteKey(): Uint8Array {
    return new Uint8Array(createHmac('sha256', this.sessionKey()).update('entrify-site-view').digest());
  }
}

export const authService = new AuthService(userRepository, {
  jwtSecret: getConfig().JWT_SECRET ?? '',
  jwtExpiresIn: getConfig().JWT_EXPIRES_IN,
});
