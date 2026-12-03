/** Shown when a request never reached the server. */
export const NETWORK_ERROR_MESSAGE = 'Could not reach Entrify. Check your connection and try again.';

/**
 * The page load, behind an object so tests can stub it (jsdom cannot navigate).
 * `leaving` is set once the page signs out or exits a view, so later 401s join it.
 */
export const browser: { assign: (url: string) => void; leaving?: Promise<never> } = {
  assign: (url) => window.location.assign(url),
};

/**
 * `fetch` for signed-in pages. A 401 means the session has ended (signed out
 * elsewhere, suspended), so the browser goes to `/login?from=<this page>` and the
 * returned promise never settles, leaving the page as it is until it unloads.
 *
 * Not for requests where 401 means wrong credentials: the login and token routes.
 */
export async function fetchOrLogin(input: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(input, init);
  if (res.status !== 401) return res;
  // Once per page: a later exit would act on the admin session the first one handed back.
  return (browser.leaving ??= signOutToLogin());
}

async function signOutToLogin(): Promise<never> {
  const { pathname, search, hash } = window.location;
  // Clear the cookie first: /login sends a browser that still holds one back to the dashboard.
  // Exit signs out like logout, except that while viewing as a user it hands the admin their own session back.
  await fetch('/api/auth/impersonation/exit', { method: 'POST' }).catch(() => undefined);
  browser.assign(`/login?from=${encodeURIComponent(pathname + search + hash)}`);
  return new Promise<never>(() => {});
}
