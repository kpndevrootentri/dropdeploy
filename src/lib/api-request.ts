import { fetchOrLogin } from '@/lib/fetch-or-login';
import { NETWORK_ERROR } from '@/lib/utils';

/**
 * Calls an API route and returns its `data`, or throws an Error carrying the
 * API's message. Errors arrive as `{ error: { code, message } }` from
 * handleApiError, or as a plain string from a few older routes. `fallback` is the
 * message when the API gives none. A 401 sends the browser to login (see
 * fetchOrLogin), so this is not for credential checks. An aborted `signal` rejects
 * like a lost connection, so callers that pass one check `signal.aborted` first.
 *
 * e.g. `apiRequest<Cohort>('/api/cohorts', { method: 'POST', body: { name: 'A' } })` resolves to the
 * reply's `data`; a 409 `{ error: { message: 'Already a member' } }` rejects with Error('Already a member').
 */
export async function apiRequest<T>(url: string, init?: { method?: string; body?: unknown; fallback?: string; signal?: AbortSignal }): Promise<T> {
  const res = await fetchOrLogin(url, {
    method: init?.method ?? 'GET',
    signal: init?.signal,
    ...(init?.body !== undefined
      ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(init.body) }
      : {}),
  }).catch(() => {
    // fetch rejects only when no answer came back (offline, DNS, dropped connection).
    throw new Error(NETWORK_ERROR);
  });
  const body = await res.json().catch(() => ({}));
  // An abort during the body read lands in the catch above, so reject here as well.
  if (init?.signal?.aborted) throw new Error(NETWORK_ERROR);
  if (!res.ok || body?.success === false) {
    throw new Error(body?.error?.message ?? body?.error ?? init?.fallback ?? `Request failed (${res.status})`);
  }
  return body.data as T;
}

/**
 * apiRequest's errors carry the API's message, or NETWORK_ERROR when no answer came back.
 * e.g. `failureMessage(new Error('Already a member'))` → 'Already a member'; a non-Error → NETWORK_ERROR.
 */
export function failureMessage(err: unknown): string {
  return err instanceof Error ? err.message : NETWORK_ERROR;
}
