/** The signed-in user as GET /api/auth/session returns it. */
export interface ClientSession {
  userId: string;
  email: string;
  role: string;
  impersonating: boolean;
  // In a batch as a student or mentor: shows the Batches item.
  inCohort: boolean;
  // May use databases: shows the Database item.
  database: boolean;
}

let pending: Promise<ClientSession | null> | null = null;

/**
 * The session (null when signed out), fetched once and shared by every caller
 * until the page unloads or `clearClientSession()` runs. A signed-out answer, a failed
 * request or a non-OK response is not kept, so the next caller tries again.
 */
export function getClientSession(): Promise<ClientSession | null> {
  if (!pending) {
    const request = fetch('/api/auth/session').then(async (res) => {
      if (!res.ok) throw new Error(`Session request failed with ${res.status}`);
      const body = await res.json();
      return (body?.data as ClientSession | undefined) ?? null;
    });
    pending = request;
    // A signed-out answer goes stale once the user signs in, even from another tab.
    const forget = (): void => {
      if (pending === request) pending = null;
    };
    request.then((session) => {
      if (!session) forget();
    }, forget);
  }
  return pending;
}

/** Call after signing in or out without a full page load, so the next caller fetches again. */
export function clearClientSession(): void {
  pending = null;
}
