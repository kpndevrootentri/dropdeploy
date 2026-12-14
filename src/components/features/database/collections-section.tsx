'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Loader2, Plus, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog, type ConfirmAsk } from '@/components/ui/confirm-dialog';
import { Input, CODE_FIELD_PROPS } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiRequest, failureMessage } from '@/lib/api-request';
import type { DatabaseCollection, DatabaseFieldType, DatabasePreset, NewDatabaseCollection } from '@/types/database.types';
import { COLLECTION_NAME_PATTERN, FIELD_TYPES, PRESETS, SELECT_CLASS, presetLabel } from './shared';

export function CollectionsSection({ handle, limit }: { handle: string; limit: number }): React.ReactElement {
  const [collections, setCollections] = useState<DatabaseCollection[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<ConfirmAsk | null>(null);

  useEffect(() => {
    apiRequest<DatabaseCollection[]>('/api/database/collections').then(setCollections).catch((e: unknown) => setError(failureMessage(e)));
  }, []);

  const askDelete = (c: DatabaseCollection): void =>
    setAsk({
      title: `Delete ${c.fullName}?`,
      description: <>Every record in it is deleted for good, and apps that use it stop working.</>,
      confirmLabel: 'Delete collection',
      destructive: true,
      confirmWord: c.name,
      onConfirm: async () => {
        await apiRequest(`/api/database/collections/${encodeURIComponent(c.name)}`, { method: 'DELETE' });
        setCollections((cur) => cur?.filter((x) => x.name !== c.name) ?? null);
        toast.success(`Deleted ${c.fullName}`);
      },
    });

  return (
    <section className="space-y-3" aria-labelledby="collections-heading">
      <h2 id="collections-heading" className="text-base font-semibold">Collections</h2>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!collections && !error && <p className="text-sm text-muted-foreground">Loading…</p>}
      {collections && (
        <>
          <div className="relative overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <caption className="sr-only">Your collections</caption>
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="pb-2 pr-4">Name</th>
                  <th className="hidden pb-2 pr-4 sm:table-cell">Access</th>
                  <th className="pb-2 pr-4">Fields</th>
                  <th className="pb-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {collections.map((c) => (
                  <tr key={c.name} className="border-b align-top">
                    <td className="py-2 pr-4">
                      <Link href={`/dashboard/database/${encodeURIComponent(c.name)}`} className="font-medium underline-offset-4 hover:underline">
                        {c.name}
                      </Link>
                      <div className="font-mono text-xs text-muted-foreground">{c.fullName}</div>
                    </td>
                    <td className="hidden py-2 pr-4 sm:table-cell">{presetLabel(c.preset)}</td>
                    <td className="py-2 pr-4 tabular-nums">{c.fields.length}</td>
                    <td className="py-2 text-right">
                      <Button variant="ghost" size="icon-xs" aria-label={`Delete ${c.fullName}`} onClick={() => askDelete(c)}>
                        <Trash2 aria-hidden />
                      </Button>
                    </td>
                  </tr>
                ))}
                {collections.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-muted-foreground">No collections yet. Create your first one below.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <NewCollectionForm
            handle={handle}
            limit={limit}
            collections={collections}
            onCreated={(c) => setCollections((cur) => [...(cur ?? []), c])}
          />
        </>
      )}
      {ask && <ConfirmDialog {...ask} onClose={() => setAsk(null)} />}
    </section>
  );
}

interface FieldRow {
  key: number;
  name: string;
  type: DatabaseFieldType;
  required: boolean;
  values: string;
  target: string;
}

const BLANK_ROW: FieldRow = { key: 0, name: '', type: 'text', required: false, values: '', target: '' };

function NewCollectionForm({
  handle,
  limit,
  collections,
  onCreated,
}: {
  handle: string;
  limit: number;
  collections: DatabaseCollection[];
  onCreated: (c: DatabaseCollection) => void;
}): React.ReactElement {
  const nextKey = useRef(1);
  const blankRow = (): FieldRow => ({ ...BLANK_ROW, key: nextKey.current++ });
  const [name, setName] = useState('');
  const [preset, setPreset] = useState<DatabasePreset>('public-read');
  const [rows, setRows] = useState<FieldRow[]>([BLANK_ROW]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const full = collections.length >= limit;
  const nameError =
    name === '' ? null : name === 'users' ? '"users" is reserved for your app\'s sign-ins.' : !COLLECTION_NAME_PATTERN.test(name) ? 'Start with a letter; use up to 30 lowercase letters, digits or underscores.' : null;
  const update = (key: number, patch: Partial<FieldRow>): void =>
    setRows((cur) => cur.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const submit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!name || nameError) return;
    const body: NewDatabaseCollection = {
      name,
      preset,
      fields: rows
        .filter((r) => r.name.trim())
        .map((r) => ({
          name: r.name.trim(),
          type: r.type,
          required: r.required,
          ...(r.type === 'select' ? { values: r.values.split(',').map((v) => v.trim()).filter(Boolean) } : {}),
          ...(r.type === 'relation' ? { target: r.target } : {}),
        })),
    };
    setPending(true);
    setError(null);
    try {
      onCreated(await apiRequest<DatabaseCollection>('/api/database/collections', { method: 'POST', body }));
      toast.success(`Created ${handle}_${name}`);
      setName('');
      setRows([blankRow()]);
    } catch (err) {
      setError(failureMessage(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">New collection</CardTitle>
        <CardDescription>{collections.length} of {limit} collections</CardDescription>
      </CardHeader>
      <CardContent>
        {full ? (
          <p className="text-sm text-muted-foreground">You have reached the limit. Delete a collection to create another.</p>
        ) : (
          <form onSubmit={(e) => void submit(e)} className="space-y-4" noValidate>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="db-collection-name">Name</Label>
                <Input
                  id="db-collection-name"
                  value={name}
                  onChange={(e) => setName(e.target.value.trim())}
                  maxLength={30}
                  autoComplete="off"
                  {...CODE_FIELD_PROPS}
                  aria-invalid={nameError !== null}
                  aria-describedby="db-collection-name-hint"
                />
                <p id="db-collection-name-hint" className={nameError ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
                  {nameError ?? <>Your code calls it <code>{handle}_{name || 'notes'}</code>.</>}
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="db-collection-preset">Who can use it</Label>
                <select
                  id="db-collection-preset"
                  value={preset}
                  onChange={(e) => setPreset(e.target.value as DatabasePreset)}
                  className={SELECT_CLASS}
                  aria-describedby="db-collection-preset-hint"
                >
                  {PRESETS.map((p) => (
                    <option key={p.value} value={p.value}>{p.label}</option>
                  ))}
                </select>
                <p id="db-collection-preset-hint" className="text-xs text-muted-foreground">
                  {PRESETS.find((p) => p.value === preset)?.help}
                </p>
              </div>
            </div>

            <fieldset className="space-y-3">
              <legend className="text-sm font-medium">Fields</legend>
              {rows.map((r, i) => {
                const n = i + 1;
                return (
                  <div key={r.key} className="grid gap-2 rounded-md border p-3 sm:grid-cols-[1fr_9rem_1fr_auto_auto] sm:items-end">
                    <div className="space-y-1">
                      <Label htmlFor={`db-field-name-${r.key}`} className="text-xs">Field {n} name</Label>
                      <Input id={`db-field-name-${r.key}`} value={r.name} autoComplete="off" {...CODE_FIELD_PROPS} onChange={(e) => update(r.key, { name: e.target.value })} />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`db-field-type-${r.key}`} className="text-xs">Field {n} type</Label>
                      <select id={`db-field-type-${r.key}`} value={r.type} className={SELECT_CLASS} onChange={(e) => update(r.key, { type: e.target.value as DatabaseFieldType })}>
                        {FIELD_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                      </select>
                    </div>
                    <div className="space-y-1">
                      {r.type === 'select' && (
                        <>
                          <Label htmlFor={`db-field-values-${r.key}`} className="text-xs">Field {n} choices, comma separated</Label>
                          <Input id={`db-field-values-${r.key}`} value={r.values} placeholder="draft, published" onChange={(e) => update(r.key, { values: e.target.value })} />
                        </>
                      )}
                      {r.type === 'relation' && (
                        <>
                          <Label htmlFor={`db-field-target-${r.key}`} className="text-xs">Field {n} links to</Label>
                          <select id={`db-field-target-${r.key}`} value={r.target} className={SELECT_CLASS} onChange={(e) => update(r.key, { target: e.target.value })}>
                            <option value="" disabled>{collections.length ? 'Choose a collection' : 'Create another collection first'}</option>
                            {collections.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
                          </select>
                        </>
                      )}
                    </div>
                    <label className="flex h-10 items-center gap-2 text-sm">
                      <input type="checkbox" checked={r.required} onChange={(e) => update(r.key, { required: e.target.checked })} />
                      Required
                      <span className="sr-only">field {n}</span>
                    </label>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove field ${n}`}
                      disabled={rows.length === 1}
                      onClick={() => setRows((cur) => cur.filter((x) => x.key !== r.key))}
                    >
                      <X aria-hidden />
                    </Button>
                  </div>
                );
              })}
              <Button variant="outline" size="sm" onClick={() => setRows((cur) => [...cur, blankRow()])}>
                <Plus aria-hidden />Add field
              </Button>
            </fieldset>

            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <Button type="submit" disabled={pending || !name || nameError !== null}>
              {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
              Create collection
            </Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
