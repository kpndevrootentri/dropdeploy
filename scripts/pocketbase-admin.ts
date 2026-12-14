/**
 * Superuser access to the shared PocketBase, for the pocketbase-*.ts scripts.
 * Reads POCKETBASE_URL, POCKETBASE_SUPERUSER_EMAIL and POCKETBASE_SUPERUSER_PASSWORD
 * from the environment or .env.
 */
import '@/lib/load-env';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

export const PB_URL = required('POCKETBASE_URL').replace(/\/+$/, '');

export interface ApiResult {
  status: number;
  // PocketBase JSON, shape depends on the endpoint.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any;
}

export async function api(
  path: string,
  { method = 'GET', body, token }: { method?: string; body?: unknown; token?: string } = {},
): Promise<ApiResult> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = token;
  const res = await fetch(`${PB_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

/** Like api(), but throws on any non-2xx so setup steps cannot fail silently. */
export async function apiOk(path: string, init?: Parameters<typeof api>[1]): Promise<ApiResult['data']> {
  const res = await api(path, init);
  if (res.status >= 300) {
    throw new Error(`${init?.method ?? 'GET'} ${path} -> ${res.status} ${JSON.stringify(res.data)}`);
  }
  return res.data;
}

export async function superuserToken(): Promise<string> {
  const data = await apiOk('/api/collections/_superusers/auth-with-password', {
    method: 'POST',
    body: {
      identity: required('POCKETBASE_SUPERUSER_EMAIL'),
      password: required('POCKETBASE_SUPERUSER_PASSWORD'),
    },
  });
  return data.token;
}
