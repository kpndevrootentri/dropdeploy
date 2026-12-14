import { getConfig } from '@/lib/config';
import { AppError, NotFoundError, ValidationError } from '@/lib/errors';
import { createLogger } from '@/lib/logger';

const log = createLogger('pocketbase');

const REQUEST_TIMEOUT_MS = 10_000;

export interface PocketBaseSettings {
  url: string;
  publicUrl: string;
  email: string;
  password: string;
  /** Lowercased emails that may use databases; null lets every user in. */
  allowedEmails: string[] | null;
}

/** Whether databases are on and this user may use them. */
export function canUseDatabase(settings: PocketBaseSettings | null, email: string | undefined): boolean {
  if (!settings || !email) return false;
  return settings.allowedEmails === null || settings.allowedEmails.includes(email.toLowerCase());
}

/** The PocketBase settings, or null when any is missing: the feature is then off. */
export function pocketBaseSettings(): PocketBaseSettings | null {
  const c = getConfig();
  if (!c.POCKETBASE_URL || !c.POCKETBASE_PUBLIC_URL || !c.POCKETBASE_SUPERUSER_EMAIL || !c.POCKETBASE_SUPERUSER_PASSWORD) {
    return null;
  }
  return {
    url: c.POCKETBASE_URL.replace(/\/+$/, ''),
    publicUrl: c.POCKETBASE_PUBLIC_URL.replace(/\/+$/, ''),
    email: c.POCKETBASE_SUPERUSER_EMAIL,
    password: c.POCKETBASE_SUPERUSER_PASSWORD,
    allowedEmails: c.POCKETBASE_ALLOWED_EMAILS
      ? c.POCKETBASE_ALLOWED_EMAILS.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)
      : null,
  };
}

export class DatabaseNotConfiguredError extends AppError {
  constructor() {
    super('DATABASE_NOT_CONFIGURED', 'Databases are not set up on this server', 503);
  }
}

const unavailable = () => new AppError('DATABASE_UNAVAILABLE', 'The database is not reachable right now. Try again shortly.', 502);

export interface IPocketBaseClient {
  request<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T>;
}

/** Superuser client for the PocketBase admin API. Never returns PocketBase's own error text to callers. */
export class PocketBaseClient implements IPocketBaseClient {
  private token: Promise<string> | null = null;

  constructor(
    private readonly getSettings: () => PocketBaseSettings | null = pocketBaseSettings,
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
  ) {}

  async request<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
    const settings = this.getSettings();
    if (!settings) throw new DatabaseNotConfiguredError();
    let res = await this.send(settings, method, path, body, await this.superuserToken(settings));
    if (res.status === 401) {
      // The cached token expired or PocketBase restarted with a new secret: log in again, once.
      this.token = null;
      res = await this.send(settings, method, path, body, await this.superuserToken(settings));
    }
    if (res.ok) return (res.status === 204 ? undefined : await res.json()) as T;
    throw await toAppError(res, method, path);
  }

  private superuserToken(settings: PocketBaseSettings): Promise<string> {
    // One login shared by concurrent requests.
    this.token ??= (async () => {
      const res = await this.send(settings, 'POST', '/api/collections/_superusers/auth-with-password', {
        identity: settings.email,
        password: settings.password,
      });
      if (!res.ok) {
        log.error('PocketBase superuser login failed', { status: res.status });
        throw unavailable();
      }
      return ((await res.json()) as { token: string }).token;
    })().catch((err) => {
      this.token = null;
      throw err;
    });
    return this.token;
  }

  private async send(settings: PocketBaseSettings, method: string, path: string, body?: unknown, token?: string): Promise<Response> {
    try {
      return await this.fetchImpl(`${settings.url}${path}`, {
        method,
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: token } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      log.error('PocketBase request failed', { method, path, error: String(err) });
      throw unavailable();
    }
  }
}

async function toAppError(res: Response, method: string, path: string): Promise<AppError> {
  const body = (await res.json().catch(() => null)) as { data?: Record<string, unknown> } | null;
  log.warn('PocketBase refused a request', { method, path, status: res.status, body: JSON.stringify(body) });
  if (res.status === 404) return new NotFoundError('Database item');
  if (res.status === 400) {
    // Only the names of the rejected keys, which are ours: PocketBase's messages stay in the log.
    const keys = Object.keys(body?.data ?? {});
    return new ValidationError(`The database refused this change${keys.length ? ` (check: ${keys.join(', ')})` : ''}`);
  }
  return unavailable();
}

export const pocketBaseClient = new PocketBaseClient();
