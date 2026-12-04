'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input, CODE_FIELD_PROPS } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { adminRequest } from '@/components/admin/admin-request';
import { normalizePackageName } from '@/lib/blocked-packages';
import { formatDate } from '@/lib/utils';
import { PACKAGE_NAME_MAX, PACKAGE_REASON_MAX } from '@/validators/package-rule.validator';

interface Rule {
  id: string;
  name: string;
  action: 'BLOCK' | 'ALLOW';
  reason: string | null;
  actorEmail: string;
  createdAt: string;
}

interface Lists {
  builtIn: Record<string, string[]>;
  rules: Rule[];
  env: { blocked: string[]; allowed: string[] };
  /** Every name a build refuses now, normalized. */
  blocked: string[];
}

const API = '/api/admin/packages';

const addedBy = (r: Rule): string => `${r.actorEmail}, ${formatDate(r.createdAt)}`;

export default function AdminPackagesPage(): React.ReactElement {
  const [lists, setLists] = useState<Lists | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [form, setForm] = useState({ name: '', reason: '' });
  const [busy, setBusy] = useState(false);
  // The built-in name the Allow dialog is open for, and its optional reason.
  const [allowing, setAllowing] = useState<string | null>(null);
  const [allowReason, setAllowReason] = useState('');
  const loaded = useRef(false);

  const load = useCallback(() => {
    adminRequest<Lists>(API)
      .then((data) => {
        loaded.current = true;
        setLists(data);
      })
      // Once the lists are on screen, a failed reload keeps them and says so.
      .catch((e: Error) => (loaded.current ? toast.error(e.message) : setError(e.message)));
  }, []);

  useEffect(load, [load]);

  const run = async (fn: () => Promise<unknown>, done: string): Promise<boolean> => {
    setBusy(true);
    try {
      await fn();
      toast.success(done);
      load();
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const block = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const name = form.name.trim();
    const body = { name, action: 'BLOCK', reason: form.reason };
    if (await run(() => adminRequest(API, { method: 'POST', body }), `Blocked ${normalizePackageName(name)}`)) setForm({ name: '', reason: '' });
  };

  const openAllow = (name: string): void => {
    setAllowReason('');
    setAllowing(name);
  };

  const allow = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const name = allowing;
    if (!name) return;
    const body = { name, action: 'ALLOW', reason: allowReason };
    if (await run(() => adminRequest(API, { method: 'POST', body }), `Allowed ${name}`)) setAllowing(null);
  };

  const remove = (name: string, done: string): void => {
    void run(() => adminRequest(`${API}?name=${encodeURIComponent(name)}`, { method: 'DELETE' }), done);
  };

  if (error) return <p className="text-sm text-destructive" role="alert">{error}</p>;
  if (!lists) return <p className="text-sm text-muted-foreground">Loading…</p>;

  const needle = normalizePackageName(query.trim());
  const matches = (name: string): boolean => normalizePackageName(name).includes(needle);
  const blocked = new Set(lists.blocked);
  const builtIn = new Set(Object.values(lists.builtIn).flat().map(normalizePackageName));
  const allowed = new Map(lists.rules.filter((r) => r.action === 'ALLOW').map((r) => [r.name, r]));
  // Blocks, plus allows left over from a name a release took off the built-in list, so they can be removed.
  const added = lists.rules.filter((r) => (r.action === 'BLOCK' || !builtIn.has(r.name)) && matches(r.name));
  const server = [
    ...lists.env.blocked.map((name) => ({ name, label: 'Blocked on the server' })),
    ...lists.env.allowed.map((name) => ({ name, label: 'Allowed on the server' })),
  ].filter((s) => matches(s.name));
  const groups = Object.entries(lists.builtIn)
    .map(([label, names]) => ({ label, names: names.filter(matches) }))
    .filter((g) => g.names.length > 0);

  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-2xl font-bold">Packages</h2>
        <p className="text-sm text-muted-foreground">
          A build stops when a dependency is on this list. Changes apply from the next build; running sites are not affected.
        </p>
      </div>

      <form onSubmit={block} className="max-w-2xl">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Block a package</CardTitle>
            <CardDescription>An npm or PyPI name. Indirect dependencies in package-lock.json are checked too.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <div className="space-y-2">
              <Label htmlFor="package-name">Package name</Label>
              <Input id="package-name" {...CODE_FIELD_PROPS} required maxLength={PACKAGE_NAME_MAX} placeholder="left-pad or @scope/name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="package-reason">Reason (optional)</Label>
              <Input id="package-reason" maxLength={PACKAGE_REASON_MAX} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
            </div>
            <Button type="submit" disabled={busy}>Block</Button>
          </CardContent>
        </Card>
      </form>

      <div className="max-w-sm space-y-2">
        <Label htmlFor="package-search">Search</Label>
        <Input id="package-search" type="search" placeholder="Package name" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>

      <section className="space-y-2">
        <h3 className="font-semibold">Added by admins</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="pb-2 pr-4">Package</th>
                <th className="pb-2 pr-4">Reason</th>
                <th className="pb-2 pr-4">Added by</th>
                <th className="pb-2"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {added.map((r) => (
                <tr key={r.id} className="border-b align-top">
                  <td className="py-2 pr-4 font-mono">
                    {r.name}
                    {r.action === 'ALLOW' ? (
                      <p className="font-sans text-xs text-muted-foreground">Old allow, no longer on the built-in list.</p>
                    ) : !blocked.has(r.name) && (
                      <p className="font-sans text-xs text-muted-foreground">Not applied: the server allows it.</p>
                    )}
                  </td>
                  <td className="py-2 pr-4">{r.reason ?? '—'}</td>
                  <td className="py-2 pr-4 text-xs text-muted-foreground">{addedBy(r)}</td>
                  <td className="py-2 text-right">
                    <Button variant="outline" size="sm" disabled={busy} aria-label={`Remove ${r.name}`} onClick={() => remove(r.name, r.action === 'ALLOW' ? `Removed the old allow for ${r.name}` : `Unblocked ${r.name}`)}>
                      Remove
                    </Button>
                  </td>
                </tr>
              ))}
              {added.length === 0 && (
                <tr>
                  <td colSpan={4} className="py-4 text-muted-foreground">{query ? 'No matches.' : 'None yet.'}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {server.length > 0 && (
        <section className="space-y-2">
          <h3 className="font-semibold">Set on the server</h3>
          <p className="text-sm text-muted-foreground">
            From BLOCKED_PACKAGES and ALLOWED_PACKAGES in the server&apos;s .env. They win over this page and can only be changed there.
          </p>
          <ul className="divide-y border-y text-sm">
            {server.map((s) => (
              <li key={`${s.label}:${s.name}`} className="flex items-center justify-between gap-4 py-2">
                <span className="font-mono">{s.name}</span>
                <Badge variant="outline">{s.label}</Badge>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-4">
        <div>
          <h3 className="font-semibold">Built-in</h3>
          <p className="text-sm text-muted-foreground">
            Kept in code: known-malicious packages, torrent clients and crypto miners. Allow a name only if it is a real package listed because an old version was bad, such as colors.
          </p>
        </div>
        {groups.map((g) => (
          <div key={g.label} className="space-y-1">
            <h4 className="text-sm font-medium text-muted-foreground">{g.label}</h4>
            <ul className="divide-y border-y text-sm">
              {g.names.map((name) => {
                const normalized = normalizePackageName(name);
                const rule = allowed.get(normalized);
                return (
                  <li key={name} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
                    <span className="font-mono">{name}</span>
                    <span className="flex flex-wrap items-center gap-2">
                      {blocked.has(normalized) ? <Badge variant="destructive">Blocked</Badge> : <Badge variant="secondary">Allowed</Badge>}
                      {rule && (
                        <span className="text-xs text-muted-foreground">
                          by {addedBy(rule)}{rule.reason ? `: ${rule.reason}` : ''}
                        </span>
                      )}
                      {!rule && !blocked.has(normalized) && <span className="text-xs text-muted-foreground">on the server</span>}
                      {rule ? (
                        <Button variant="outline" size="sm" disabled={busy} aria-label={`Undo allow for ${name}`} onClick={() => remove(normalized, `${name} is blocked again`)}>
                          Undo
                        </Button>
                      ) : blocked.has(normalized) && (
                        <Button variant="outline" size="sm" disabled={busy} aria-label={`Allow ${name}`} onClick={() => openAllow(name)}>
                          Allow
                        </Button>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        {groups.length === 0 && <p className="text-sm text-muted-foreground">No built-in names match.</p>}
      </section>

      <Dialog open={allowing !== null} onOpenChange={(open) => { if (!open) setAllowing(null); }}>
        <DialogContent>
          <form onSubmit={allow} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Allow {allowing}?</DialogTitle>
              <DialogDescription>Builds can install it again, from the next build.</DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor="allow-reason">Reason (optional)</Label>
              <Textarea id="allow-reason" rows={2} maxLength={PACKAGE_REASON_MAX} value={allowReason} onChange={(e) => setAllowReason(e.target.value)} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setAllowing(null)}>Cancel</Button>
              <Button type="submit" disabled={busy}>Allow</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
