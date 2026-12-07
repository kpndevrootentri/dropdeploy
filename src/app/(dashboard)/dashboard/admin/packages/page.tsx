'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input, CODE_FIELD_PROPS } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { apiRequest } from '@/lib/api-request';
import { normalizePackageName } from '@/lib/blocked-packages';
import { cn, formatDate } from '@/lib/utils';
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
const CHIP = 'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-xs';

const addedBy = (r: Rule): string => `${r.actorEmail}, ${formatDate(r.createdAt)}`;

/** Whether a package name contains the search, which is already normalized: nameMatches('col', 'Colors') is true. */
const nameMatches = (needle: string, name: string): boolean => normalizePackageName(name).includes(needle);

export default function AdminPackagesPage(): React.ReactElement {
  const [lists, setLists] = useState<Lists | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [form, setForm] = useState({ name: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const [openGroups, setOpenGroups] = useState<string[]>([]);
  // The built-in name the Allow dialog is open for, and its optional reason.
  const [allowing, setAllowing] = useState<string | null>(null);
  const [allowReason, setAllowReason] = useState('');
  const loaded = useRef(false);

  const load = useCallback(() => {
    apiRequest<Lists>(API)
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
    if (await run(() => apiRequest(API, { method: 'POST', body }), `Blocked ${normalizePackageName(name)}`)) setForm({ name: '', reason: '' });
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
    if (await run(() => apiRequest(API, { method: 'POST', body }), `Allowed ${name}`)) setAllowing(null);
  };

  const remove = (name: string, done: string): void => {
    void run(() => apiRequest(`${API}?name=${encodeURIComponent(name)}`, { method: 'DELETE' }), done);
  };

  if (error) return <p className="text-sm text-destructive" role="alert">{error}</p>;
  if (!lists) return <p className="text-sm text-muted-foreground">Loading…</p>;

  const needle = normalizePackageName(query.trim());
  const matches = (name: string): boolean => nameMatches(needle, name);
  const blocked = new Set(lists.blocked);
  const builtIn = new Set(Object.values(lists.builtIn).flat().map(normalizePackageName));
  const allowed = new Map(lists.rules.filter((r) => r.action === 'ALLOW').map((r) => [r.name, r]));
  // The server refuses an Allow while an admin block or BLOCKED_PACKAGES also covers the name.
  const adminBlocked = new Set(lists.rules.filter((r) => r.action === 'BLOCK').map((r) => r.name));
  const serverBlocked = new Set(lists.env.blocked);
  const changes = lists.rules.filter((r) => matches(r.name));
  const envBlocked = lists.env.blocked.filter(matches);
  const envAllowed = lists.env.allowed.filter(matches);
  const groups = Object.entries(lists.builtIn)
    .map(([label, names]) => ({ label, names: names.filter(matches) }))
    .filter((g) => g.names.length > 0);
  const builtInShown = groups.reduce((sum, g) => sum + g.names.length, 0);

  const toggleGroup = (label: string): void =>
    setOpenGroups((open) => (open.includes(label) ? open.filter((openLabel) => openLabel !== label) : [...open, label]));

  const search = (value: string): void => {
    setQuery(value);
    const next = normalizePackageName(value.trim());
    // A search opens every group with a match; clearing it closes them all.
    setOpenGroups(next ? Object.entries(lists.builtIn).filter(([, names]) => names.some((n) => nameMatches(next, n))).map(([label]) => label) : []);
  };

  // What a rule does now, and the toast its Remove button shows.
  const describe = (r: Rule): { badge: React.ReactNode; note?: string; done: string; isUndo?: boolean } => {
    if (r.action === 'BLOCK') {
      return {
        badge: <Badge variant="destructive">Blocked</Badge>,
        note: blocked.has(r.name) ? undefined : 'Not applied: the server allows it.',
        done: `Unblocked ${r.name}`,
      };
    }
    if (!builtIn.has(r.name)) {
      return { badge: <Badge variant="outline">Old allow</Badge>, note: 'No longer on the built-in list.', done: `Removed the old allow for ${r.name}` };
    }
    return {
      badge: <Badge variant="secondary">Allowed</Badge>,
      note: blocked.has(r.name) ? 'Not applied: the server blocks it.' : undefined,
      done: `${r.name} is blocked again`,
      isUndo: true,
    };
  };

  return (
    <div className="max-w-5xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold">Packages</h2>
          <p className="text-sm text-muted-foreground">A build stops when a dependency is blocked. Changes apply from the next build.</p>
        </div>
        <div className="w-full sm:w-64">
          <Label htmlFor="package-search" className="sr-only">Search packages</Label>
          <Input id="package-search" type="search" placeholder="Search packages" value={query} onChange={(e) => search(e.target.value)} />
        </div>
      </div>

      <form onSubmit={block} className="space-y-1.5">
        <div className="flex flex-col gap-2 sm:flex-row">
          <Label htmlFor="package-name" className="sr-only">Package to block</Label>
          <Input id="package-name" {...CODE_FIELD_PROPS} className="sm:w-72" required maxLength={PACKAGE_NAME_MAX} placeholder="Package to block" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <Label htmlFor="package-reason" className="sr-only">Reason (optional)</Label>
          <Input id="package-reason" className="sm:flex-1" maxLength={PACKAGE_REASON_MAX} placeholder="Reason (optional)" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} />
          <Button type="submit" disabled={busy}>Block</Button>
        </div>
        <p className="text-xs text-muted-foreground">An npm or PyPI name, such as left-pad or @scope/name. Indirect dependencies in package-lock.json are checked too.</p>
      </form>

      <section className="space-y-2">
        <h3 className="font-semibold">Changed by admins <span className="text-sm font-normal text-muted-foreground">{changes.length}</span></h3>
        {changes.length === 0 ? (
          <p className="text-sm text-muted-foreground">{query ? 'No matches.' : 'None yet.'}</p>
        ) : (
          <ul className="divide-y rounded-md border text-sm">
            {changes.map((r) => {
              const { badge, note, done, isUndo } = describe(r);
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5">
                  <span className="font-mono">{r.name}</span>
                  {badge}
                  <span className="order-last basis-full text-xs text-muted-foreground sm:order-none sm:basis-0 sm:flex-1">
                    {note && <span>{note} </span>}
                    {r.reason && <span className="text-sm text-foreground">{r.reason} · </span>}
                    by {addedBy(r)}
                  </span>
                  <Button variant="ghost" size="sm" className="ml-auto h-7 sm:ml-0" disabled={busy} aria-label={isUndo ? `Undo allow for ${r.name}` : `Remove ${r.name}`} onClick={() => remove(r.name, done)}>
                    {isUndo ? 'Undo' : 'Remove'}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {(envBlocked.length > 0 || envAllowed.length > 0) && (
        <section className="space-y-2">
          <h3 className="font-semibold">Set on the server</h3>
          <p className="text-xs text-muted-foreground">
            From BLOCKED_PACKAGES and ALLOWED_PACKAGES in the server&apos;s .env. They win over this page and can only be changed there.
          </p>
          {[
            { label: 'Blocked', names: envBlocked },
            { label: 'Allowed', names: envAllowed },
          ].filter((s) => s.names.length > 0).map((s) => (
            <div key={s.label} className="flex flex-wrap items-center gap-1.5 text-sm">
              <span className="mr-1 text-muted-foreground">{s.label}:</span>
              {s.names.map((name) => <span key={name} className={CHIP}>{name}</span>)}
            </div>
          ))}
        </section>
      )}

      <section className="space-y-2">
        <h3 className="font-semibold">Built-in <span className="text-sm font-normal text-muted-foreground">{builtInShown}</span></h3>
        <p className="text-xs text-muted-foreground">
          Kept in code: known-malicious packages, torrent clients and crypto miners. Click a name to allow it, only if it is a real package listed because an old version was bad, such as colors.
        </p>
        {groups.length === 0 ? (
          <p className="text-sm text-muted-foreground">No built-in names match.</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {groups.map((g, index) => {
              const allowedHere = g.names.filter((name) => !blocked.has(normalizePackageName(name))).length;
              const isOpen = openGroups.includes(g.label);
              // Labels hold spaces and colons, so the id uses the position instead.
              const namesId = `built-in-group-${index}`;
              return (
                <li key={g.label} className="px-3">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={namesId}
                    onClick={() => toggleGroup(g.label)}
                    className="flex w-full items-center justify-between gap-2 rounded-sm py-2 text-left text-sm font-medium focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="flex items-center gap-2">
                      {g.label}
                      <span className="text-xs font-normal text-muted-foreground">{g.names.length}</span>
                      {allowedHere > 0 && <span className="rounded bg-secondary px-1.5 text-xs font-normal">{allowedHere} allowed</span>}
                    </span>
                    <ChevronDown className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform', isOpen && 'rotate-180')} aria-hidden="true" />
                  </button>
                  <ul id={namesId} hidden={!isOpen} className="flex flex-wrap gap-1.5 pb-3">
                    {g.names.map((name) => {
                      const normalized = normalizePackageName(name);
                      const rule = allowed.get(normalized);
                      const isBlocked = blocked.has(normalized);
                      // No Allow button where the server would refuse it: an admin allow the server overrides,
                      // an admin block on the same name, or a name in BLOCKED_PACKAGES.
                      const locked = adminBlocked.has(normalized)
                        ? 'Blocked, and an admin blocked it too. Remove that under Changed by admins first.'
                        : serverBlocked.has(normalized)
                          ? 'Blocked on the server (BLOCKED_PACKAGES), which wins over this page.'
                          : undefined;
                      const status = rule
                        ? `Allowed by ${addedBy(rule)}${isBlocked ? ', but the server blocks it' : ''}. Undo it under Changed by admins.`
                        : (locked ?? 'Allowed on the server.');
                      return (
                        <li key={name}>
                          {isBlocked && !rule && !locked ? (
                            <button type="button" className={cn(CHIP, 'bg-muted/40 hover:bg-muted disabled:opacity-50')} disabled={busy} aria-label={`Allow ${name}`} title="Blocked. Click to allow." onClick={() => openAllow(name)}>
                              {name}
                            </button>
                          ) : (
                            <span className={cn(CHIP, isBlocked ? 'bg-muted/40' : 'border-emerald-600/40 bg-emerald-600/10')} title={status}>
                              {!isBlocked && <Check className="h-3 w-3" aria-hidden="true" />}
                              {name}
                              <span className="sr-only">({status})</span>
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </li>
              );
            })}
          </ul>
        )}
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
