import type { GitProvider, SourceType } from '@prisma/client';
import {
  gitProviderRepository,
  type IGitProviderRepository,
} from '@/repositories/git-provider.repository';
import { encryptionService, type IEncryptionService } from '@/services/encryption';
import { createLogger } from '@/lib/logger';
import { AppError, GitReconnectRequiredError, NotFoundError } from '@/lib/errors';
import type { GitSource } from '@/lib/git-url';
import { getConfig } from '@/lib/config';
import { fetchGitHubRepos, type RepoItem } from '@/lib/providers/github';
import { fetchGitLabRepos, refreshGitLabToken, gitlabCallbackUrl } from '@/lib/providers/gitlab';

export type { RepoItem } from '@/lib/providers/github';

const log = createLogger('git-provider-service');

/** Repos per page from listRepos; a page this full means there may be another. */
export const REPO_PAGE_SIZE = 50;

/** Safe public representation — never exposes tokens. */
export interface GitProviderInfo {
  id: string;
  provider: SourceType;
  username: string;
  avatarUrl: string | null;
  tokenExpiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ConnectGitProviderDto {
  provider: SourceType;
  providerUserId: string;
  username: string;
  avatarUrl?: string | null;
  accessToken: string;
  refreshToken?: string | null;
  /** seconds until expiry returned by GitLab; null/undefined for GitHub */
  expiresInSeconds?: number | null;
}

export interface IGitProviderService {
  connect(userId: string, dto: ConnectGitProviderDto): Promise<GitProviderInfo>;
  disconnect(userId: string, provider: SourceType): Promise<void>;
  listByUser(userId: string): Promise<GitProviderInfo[]>;
  /** Returns decrypted access token, auto-refreshing GitLab tokens if near expiry. */
  getTokenForDeployment(userId: string, provider: SourceType): Promise<string | null>;
  /** As getTokenForDeployment, but a GitLab refresh that was rejected (connection removed) throws GitReconnectRequiredError. */
  getTokenOrReconnect(userId: string, provider: SourceType): Promise<string | null>;
  listRepos(userId: string, provider: GitSource, query: string, page: number): Promise<RepoItem[]>;
}

export class GitProviderService implements IGitProviderService {
  constructor(
    private readonly repo: IGitProviderRepository,
    private readonly encryption: IEncryptionService,
  ) {}

  async connect(userId: string, dto: ConnectGitProviderDto): Promise<GitProviderInfo> {
    const encToken = this.encryption.encrypt(dto.accessToken);
    let encRefresh = null;
    let tokenExpiresAt: Date | null = null;

    if (dto.refreshToken) {
      encRefresh = this.encryption.encrypt(dto.refreshToken);
    }
    if (dto.expiresInSeconds) {
      tokenExpiresAt = new Date(Date.now() + dto.expiresInSeconds * 1000);
    }

    const record = await this.repo.upsert(userId, {
      provider: dto.provider,
      providerUserId: dto.providerUserId,
      username: dto.username,
      avatarUrl: dto.avatarUrl ?? null,
      encryptedToken: encToken.encryptedValue,
      iv: encToken.iv,
      authTag: encToken.authTag,
      encryptedRefreshToken: encRefresh?.encryptedValue ?? null,
      refreshIv: encRefresh?.iv ?? null,
      refreshAuthTag: encRefresh?.authTag ?? null,
      tokenExpiresAt,
    });

    log.info('Git provider connected', { userId, provider: dto.provider, username: dto.username });

    return this.toInfo(record);
  }

  async disconnect(userId: string, provider: SourceType): Promise<void> {
    const existing = await this.repo.findByUserAndProvider(userId, provider);
    if (!existing) {
      throw new NotFoundError(`${provider} connection`);
    }
    await this.repo.delete(userId, provider);
    log.info('Git provider disconnected', { userId, provider });
  }

  async listByUser(userId: string): Promise<GitProviderInfo[]> {
    const records = await this.repo.findByUserId(userId);
    return records.map((r) => this.toInfo(r));
  }

  async getTokenForDeployment(userId: string, provider: SourceType): Promise<string | null> {
    const record = await this.repo.findByUserAndProvider(userId, provider);
    return record ? this.tokenFor(record) : null;
  }

  async getTokenOrReconnect(userId: string, provider: SourceType): Promise<string | null> {
    const record = await this.repo.findByUserAndProvider(userId, provider);
    return record ? await this.tokenFor(record) ?? this.refreshFailed(record) : null;
  }

  async listRepos(userId: string, provider: GitSource, query: string, page: number): Promise<RepoItem[]> {
    const record = await this.repo.findByUserAndProvider(userId, provider);
    // Gone: disconnected, or removed when GitLab rejected its refresh token on an earlier request.
    if (!record) throw new GitReconnectRequiredError(provider);
    const pageQuery = { query, page, perPage: REPO_PAGE_SIZE };
    const token = await this.tokenFor(record) ?? await this.refreshFailed(record);
    return this.withGitLabRefresh(record, token, (t) => (provider === 'GITHUB' ? fetchGitHubRepos(t, pageQuery) : fetchGitLabRepos(t, pageQuery)));
  }

  /** Runs a repo read with the user's token, or with none to try public access when not connected or the token is unreadable. */
  async readRepo<T>(userId: string, provider: GitSource, call: (token: string | undefined) => Promise<T>): Promise<T> {
    const record = await this.repo.findByUserAndProvider(userId, provider);
    if (!record) return call(undefined);
    let token: string;
    try {
      token = await this.tokenFor(record) ?? await this.refreshFailed(record);
    } catch (err) {
      if (err instanceof GitReconnectRequiredError) throw err;
      return call(undefined); // Token unreadable or GitLab unreachable
    }
    return this.withGitLabRefresh(record, token, call);
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /** Decrypted access token, refreshing a GitLab token near expiry; null when that refresh fails. */
  private async tokenFor(record: GitProvider): Promise<string | null> {
    // GitLab tokens expire — proactively refresh if within 5 minutes of expiry
    if (record.provider === 'GITLAB' && record.tokenExpiresAt) {
      const fiveMinMs = 5 * 60 * 1000;
      if (record.tokenExpiresAt.getTime() - Date.now() <= fiveMinMs) {
        const refreshed = await this.refreshGitLabToken(record);
        if (!refreshed) return null; // revoked (record deleted) or GitLab unreachable
        return refreshed;
      }
    }

    return this.encryption.decrypt({
      encryptedValue: record.encryptedToken,
      iv: record.iv,
      authTag: record.authTag,
    });
  }

  /** A GitLab token refused before its recorded expiry gets one refresh before asking the user to reconnect. */
  private async withGitLabRefresh<T>(record: GitProvider, token: string, call: (token: string) => Promise<T>): Promise<T> {
    try {
      return await call(token);
    } catch (err) {
      if (record.provider !== 'GITLAB' || !(err instanceof GitReconnectRequiredError)) throw err;
      const refreshed = await this.refreshGitLabToken(record) ?? await this.refreshFailed(record);
      return call(refreshed);
    }
  }

  /** A rejected refresh deletes the connection; one that could not reach GitLab keeps it for the next try. */
  private async refreshFailed(record: GitProvider): Promise<never> {
    const kept = await this.repo.findByUserAndProvider(record.userId, record.provider);
    if (!kept) throw new GitReconnectRequiredError('GITLAB');
    throw new AppError('GIT_PROVIDER_UNAVAILABLE', 'Could not renew your GitLab sign-in right now. Try again in a moment.', 502);
  }

  private async refreshGitLabToken(record: GitProvider): Promise<string | null> {
    if (!record.encryptedRefreshToken || !record.refreshIv || !record.refreshAuthTag) {
      await this.repo.delete(record.userId, record.provider);
      return null;
    }

    const currentRefreshToken = this.encryption.decrypt({
      encryptedValue: record.encryptedRefreshToken,
      iv: record.refreshIv,
      authTag: record.refreshAuthTag,
    });

    const { GITLAB_CLIENT_ID, GITLAB_CLIENT_SECRET, APP_URL } = getConfig();
    if (!GITLAB_CLIENT_ID || !GITLAB_CLIENT_SECRET || !APP_URL) {
      log.error('GitLab OAuth not configured — cannot refresh token');
      return null;
    }

    try {
      const data = await refreshGitLabToken(
        GITLAB_CLIENT_ID,
        GITLAB_CLIENT_SECRET,
        currentRefreshToken,
        gitlabCallbackUrl(APP_URL),
      );

      if (!data.access_token || !data.refresh_token) {
        // A concurrent refresh that rotated the token first spends ours: use the token it stored.
        // ponytail: not serialized; losing the race before the winner's write lands still disconnects. A per-user lock fixes that.
        const current = await this.repo.findByUserAndProvider(record.userId, record.provider);
        if (current && current.encryptedRefreshToken !== record.encryptedRefreshToken) {
          return this.encryption.decrypt({
            encryptedValue: current.encryptedToken,
            iv: current.iv,
            authTag: current.authTag,
          });
        }
        log.warn('GitLab refresh token rejected — disconnecting provider', { userId: record.userId });
        await this.repo.delete(record.userId, record.provider);
        return null;
      }

      const encToken = this.encryption.encrypt(data.access_token);
      const encRefresh = this.encryption.encrypt(data.refresh_token);
      const tokenExpiresAt = typeof data.expires_in === 'number'
        ? new Date(Date.now() + data.expires_in * 1000)
        : null;

      await this.repo.updateToken(record.id, {
        encryptedToken: encToken.encryptedValue,
        iv: encToken.iv,
        authTag: encToken.authTag,
        encryptedRefreshToken: encRefresh.encryptedValue,
        refreshIv: encRefresh.iv,
        refreshAuthTag: encRefresh.authTag,
        tokenExpiresAt,
      });

      return data.access_token;
    } catch (err) {
      // Network error, rate limit or GitLab outage: keep the connection for the next try.
      log.error('GitLab token refresh error', { error: String(err) });
      return null;
    }
  }

  private toInfo(record: GitProvider): GitProviderInfo {
    return {
      id: record.id,
      provider: record.provider,
      username: record.username,
      avatarUrl: record.avatarUrl,
      tokenExpiresAt: record.tokenExpiresAt,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

}

export const gitProviderService = new GitProviderService(
  gitProviderRepository,
  encryptionService,
);
