/**
 * Proves one tenant cannot read another's data on the shared PocketBase.
 * Run it before and after every PocketBase upgrade (docs/pocketbase.md).
 *
 * Creates two throwaway tenants A and B, then, as A's app user and as an
 * anonymous client, tries every read path into B's collection: direct list,
 * @collection filter, filter through a relation, expand, realtime and a
 * back-relation filter. Some of those setups (a relation from A into B) are
 * ones Entrify itself never creates; they are here because the check is
 * about PocketBase's enforcement, not about Entrify's validation.
 * Also shows the one known leak, a tenant-written rule that references B,
 * which is why Entrify only allows its four presets.
 * Exits non-zero on any unexpected leak, and deletes everything it created.
 *
 * Usage (on the server, in the app directory):
 *   npx tsx scripts/pocketbase-isolation-check.ts
 */
import { api, apiOk, PB_URL, superuserToken } from './pocketbase-admin';

const RIGHT = 'right-guess';
const WRONG = 'wrong-guess';
const PASSWORD = `Iso-${Date.now()}-pw`;

// Handles have no underscores, so "<handle>_" is an unambiguous tenant prefix.
const stamp = process.hrtime.bigint().toString(36).slice(-8);
const A = `isoa${stamp}`;
const B = `isob${stamp}`;
const G = (handle: string) => `@request.auth.collectionName = "${handle}_users"`;

const created: string[] = [];
let failures = 0;

function check(ok: boolean, label: string, detail: unknown): void {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'LEAK'}  ${label}  (${JSON.stringify(detail)})`);
}

async function createCollection(token: string, body: Record<string, unknown>): Promise<string> {
  const data = await apiOk('/api/collections', { method: 'POST', body, token });
  created.push(data.name);
  return data.id;
}

function usersCollection(handle: string) {
  const self = 'id = @request.auth.id';
  return {
    name: `${handle}_users`,
    type: 'auth',
    createRule: '',
    listRule: self,
    viewRule: self,
    updateRule: self,
    deleteRule: self,
  };
}

function appUsersRules(handle: string) {
  const g = G(handle);
  return { listRule: g, viewRule: g, createRule: g, updateRule: g, deleteRule: g };
}

const list = (collection: string, token: string | undefined, query = '') =>
  api(`/api/collections/${collection}/records?${query}`, { token });

const filter = (expr: string) => `filter=${encodeURIComponent(expr)}`;

/** Number of realtime events on `topic` while `trigger` runs, for the given auth. */
async function realtimeEvents(topic: string, token: string | undefined, trigger: () => Promise<void>): Promise<number> {
  const abort = new AbortController();
  const res = await fetch(`${PB_URL}/api/realtime`, { signal: abort.signal });
  if (!res.body) throw new Error('realtime: no response body');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let events = 0;
  let onConnect: (clientId: string) => void = () => {};
  const connected = new Promise<string>((resolve) => (onConnect = resolve));

  const pump = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let end;
        while ((end = buffer.indexOf('\n\n')) !== -1) {
          const raw = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const event = /^event:(.*)$/m.exec(raw)?.[1].trim();
          const data = /^data:(.*)$/m.exec(raw)?.[1].trim();
          if (event === 'PB_CONNECT' && data) onConnect(JSON.parse(data).clientId);
          else if (event === topic) events++;
        }
      }
    } catch {
      // Aborted below once the trigger has had time to broadcast.
    }
  })();

  try {
    const clientId = await Promise.race([
      connected,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('realtime: no PB_CONNECT')), 5000)),
    ]);
    await apiOk('/api/realtime', { method: 'POST', body: { clientId, subscriptions: [topic] }, token });
    await trigger();
    await new Promise((resolve) => setTimeout(resolve, 1500));
  } finally {
    abort.abort();
    await pump;
  }
  return events;
}

async function main(): Promise<void> {
  const su = await superuserToken();
  console.log(`tenants: ${A}, ${B}`);

  // ── Setup, as the superuser ──────────────────────────────────────────────
  const aUsersId = await createCollection(su, usersCollection(A));
  await createCollection(su, usersCollection(B));

  const bSecret = `${B}_secret`;
  const bSecretId = await createCollection(su, {
    name: bSecret,
    type: 'base',
    ...appUsersRules(B),
    fields: [
      { name: 'secret', type: 'text', max: 10000 },
      // Lets A's users collection reach B through a back-relation.
      { name: 'auser', type: 'relation', collectionId: aUsersId, maxSelect: 1 },
    ],
  });

  const aNotes = `${A}_notes`;
  await createCollection(su, {
    name: aNotes,
    type: 'base',
    ...appUsersRules(A),
    fields: [
      { name: 'title', type: 'text', max: 10000 },
      { name: 'ref', type: 'relation', collectionId: bSecretId, maxSelect: 1 },
    ],
  });

  const aUser = await apiOk(`/api/collections/${A}_users/records`, {
    method: 'POST',
    body: { email: `${A}@example.com`, password: PASSWORD, passwordConfirm: PASSWORD },
    token: su,
  });
  const secret = await apiOk(`/api/collections/${bSecret}/records`, {
    method: 'POST',
    body: { secret: RIGHT, auser: aUser.id },
    token: su,
  });
  await apiOk(`/api/collections/${aNotes}/records`, {
    method: 'POST',
    body: { title: 'note', ref: secret.id },
    token: su,
  });

  const aToken: string = (
    await apiOk(`/api/collections/${A}_users/auth-with-password`, {
      method: 'POST',
      body: { identity: `${A}@example.com`, password: PASSWORD },
    })
  ).token;

  // Controls: without them a 0 below could mean a broken setup rather than isolation.
  check((await list(aNotes, aToken)).data?.totalItems === 1, 'control: A sees its own note', 1);
  check((await list(bSecret, su)).data?.totalItems === 1, 'control: superuser sees B secret', 1);

  // ── Probes, as A's app user and as anonymous ─────────────────────────────
  for (const [who, token] of [[`${A} user`, aToken], ['anonymous', undefined]] as const) {
    const direct = await list(bSecret, token);
    check(direct.status >= 400 || direct.data?.totalItems === 0, `${who}: direct list of B`, direct.data?.totalItems ?? direct.status);

    const coll = await list(aNotes, token, filter(`@collection.${bSecret}.secret ?= "${RIGHT}"`));
    check(coll.status >= 400, `${who}: @collection filter into B is refused`, coll.status);

    for (const guess of [RIGHT, WRONG]) {
      const rel = await list(aNotes, token, filter(`ref.secret = "${guess}"`));
      check((rel.data?.totalItems ?? 0) === 0, `${who}: relation filter into B (${guess})`, rel.data?.totalItems ?? rel.status);

      const back = await list(`${A}_users`, token, filter(`${bSecret}_via_auser.secret ?= "${guess}"`));
      check((back.data?.totalItems ?? 0) === 0, `${who}: back-relation filter into B (${guess})`, back.data?.totalItems ?? back.status);
    }

    const expanded = await list(aNotes, token, 'expand=ref');
    const leaked = JSON.stringify(expanded.data ?? {}).includes(RIGHT);
    check(!leaked, `${who}: expand into B hides B's value`, leaked ? 'value present' : 'absent');
  }

  // ── Realtime ─────────────────────────────────────────────────────────────
  let n = 0;
  const createInB = async () => {
    await apiOk(`/api/collections/${bSecret}/records`, { method: 'POST', body: { secret: `rt-${n++}` }, token: su });
  };
  check((await realtimeEvents(bSecret, su, createInB)) === 1, 'control: superuser gets the realtime event', 1);
  check((await realtimeEvents(bSecret, aToken, createInB)) === 0, `${A} user: realtime on B`, 0);
  check((await realtimeEvents(bSecret, undefined, createInB)) === 0, 'anonymous: realtime on B', 0);

  // ── The known oracle: a rule written by tenant A that references B ───────
  const aOracle = `${A}_oracle`;
  const oracleRule = (guess: string) => `${G(A)} && @collection.${bSecret}.secret ?= "${guess}"`;
  await createCollection(su, { name: aOracle, type: 'base', listRule: oracleRule(RIGHT), fields: [] });
  await apiOk(`/api/collections/${aOracle}/records`, { method: 'POST', body: {}, token: su });
  const right = (await list(aOracle, aToken)).data?.totalItems;
  await apiOk(`/api/collections/${aOracle}`, { method: 'PATCH', body: { listRule: oracleRule(WRONG) }, token: su });
  const wrong = (await list(aOracle, aToken)).data?.totalItems;
  if (right === 1 && wrong === 0) {
    console.log(`note  expected leak: tenant-written rules (Entrify only allows presets)  (right=${right}, wrong=${wrong})`);
  } else {
    console.log(`note  tenant-written rule oracle not reproduced (right=${right}, wrong=${wrong})`);
  }
}

async function cleanup(): Promise<void> {
  if (created.length === 0) return;
  const su = await superuserToken();
  // Newest first, because later collections hold relations to earlier ones.
  for (const name of [...created].reverse()) {
    const res = await api(`/api/collections/${name}`, { method: 'DELETE', token: su });
    if (res.status >= 300) console.error(`could not delete ${name}: ${res.status} ${JSON.stringify(res.data)}`);
  }
  console.log(`cleaned up ${created.length} collection(s)`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    failures++;
  })
  .finally(async () => {
    try {
      await cleanup();
    } catch (err) {
      console.error('cleanup failed:', err instanceof Error ? err.message : err);
      failures++;
    }
    console.log(failures ? `FAILED: ${failures} problem(s)` : 'PASS: no cross-tenant leak');
    process.exit(failures ? 1 : 0);
  });
