import { NETWORK_ERROR } from '@/lib/utils';

/**
 * Calls an admin API route and returns its `data`, or throws an Error carrying
 * the API's message. Errors arrive as `{ error: { code, message } }` from
 * handleApiError, or as a plain string from a few older routes. `fallback` is the
 * message when the API gives none.
 */
export async function adminRequest<T>(url: string, init?: { method?: string; body?: unknown; fallback?: string }): Promise<T> {
  const res = await fetch(url, {
    method: init?.method ?? 'GET',
    ...(init?.body !== undefined
      ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(init.body) }
      : {}),
  }).catch(() => {
    // fetch rejects only when no answer came back (offline, DNS, dropped connection).
    throw new Error(NETWORK_ERROR);
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.success === false) {
    throw new Error(body?.error?.message ?? body?.error ?? init?.fallback ?? `Request failed (${res.status})`);
  }
  return body.data as T;
}
