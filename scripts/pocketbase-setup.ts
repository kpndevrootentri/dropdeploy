/**
 * One-time (and safe to re-run) settings for the shared PocketBase:
 * removes the default "users" collection, turns on rate limits, trusts Caddy's
 * X-Forwarded-For so those limits are per client rather than one bucket for
 * everyone, and schedules daily backups. Prints only what it changed.
 *
 * Usage (on the server, in the app directory):
 *   npx tsx scripts/pocketbase-setup.ts
 */
import { api, apiOk, superuserToken } from './pocketbase-admin';

const WANTED = {
  rateLimits: {
    enabled: true,
    rules: [
      // Password guessing and sign-up spam are the abuse that matters most.
      { label: '*:auth', audience: '', duration: 10, maxRequests: 5 },
      { label: '*:create', audience: '', duration: 10, maxRequests: 20 },
      { label: '/api/', audience: '', duration: 10, maxRequests: 300 },
    ],
  },
  // Caddy appends the client address, so the rightmost value is the one it vouches for.
  trustedProxy: { headers: ['X-Forwarded-For'], useLeftmostIP: false },
  backups: { cron: '0 3 * * *', cronMaxKeep: 7 },
};

async function main(): Promise<void> {
  const token = await superuserToken();
  let changed = 0;

  // Every tenant gets its own <handle>_users; a shared "users" would be open to all of them.
  const users = await api('/api/collections/users', { token });
  if (users.status === 200) {
    await apiOk('/api/collections/users', { method: 'DELETE', token });
    console.log('deleted the default "users" collection');
    changed++;
  } else if (users.status !== 404) {
    throw new Error(`GET /api/collections/users -> ${users.status} ${JSON.stringify(users.data)}`);
  }

  const settings = await apiOk('/api/settings', { token });
  const patch: Record<string, unknown> = {};
  if (JSON.stringify(settings.rateLimits) !== JSON.stringify(WANTED.rateLimits)) patch.rateLimits = WANTED.rateLimits;
  if (JSON.stringify(settings.trustedProxy) !== JSON.stringify(WANTED.trustedProxy)) patch.trustedProxy = WANTED.trustedProxy;
  if (settings.backups?.cron !== WANTED.backups.cron || settings.backups?.cronMaxKeep !== WANTED.backups.cronMaxKeep) {
    // Keep any S3 backup settings already there.
    patch.backups = { ...settings.backups, ...WANTED.backups };
  }
  if (Object.keys(patch).length > 0) {
    await apiOk('/api/settings', { method: 'PATCH', body: patch, token });
    for (const [key, value] of Object.entries(patch)) console.log(`set ${key}: ${JSON.stringify(value)}`);
    changed += Object.keys(patch).length;
  }

  console.log(changed ? `done, ${changed} change(s)` : 'already set up, nothing changed');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
