'use client';

import { useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { ChevronRight, Loader2, Plus, Table2, Trash2, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, type ConfirmAsk } from '@/components/ui/confirm-dialog';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input, CODE_FIELD_PROPS } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiRequest, failureMessage } from '@/lib/api-request';
import { cn } from '@/lib/utils';
import type { DatabaseCollection, DatabaseFieldType, DatabasePreset, NewDatabaseCollection } from '@/types/database.types';
import {
  COLLECTION_NAME_PATTERN,
  FIELD_TYPES,
  PRESETS,
  SELECT_CLASS,
  TEMPLATES,
  presetLabel,
  type CollectionTemplate,
} from './shared';

export function CollectionsSection({
  handle,
  limit,
  collections,
  error,
  onChange,
  creating,
  onCreatingChange,
}: {
  handle: string;
  limit: number;
  collections: DatabaseCollection[] | null;
  error: string | null;
  onChange: (update: (cur: DatabaseCollection[] | null) => DatabaseCollection[] | null) => void;
  /** The new-collection dialog is open; held by the page so its checklist can open it too. */
  creating: boolean;
  onCreatingChange: (open: boolean) => void;
}): React.ReactElement {
  const [ask, setAsk] = useState<ConfirmAsk | null>(null);
  const setCreating = onCreatingChange;
  const full = (collections?.length ?? 0) >= limit;

  const askDelete = (c: DatabaseCollection): void =>
    setAsk({
      title: `Delete ${c.name}?`,
      description: <>Every record in it is deleted for good, and apps that use it stop working.</>,
      confirmLabel: 'Delete collection',
      destructive: true,
      confirmWord: c.name,
      onConfirm: async () => {
        await apiRequest(`/api/database/collections/${encodeURIComponent(c.name)}`, { method: 'DELETE' });
        onChange((cur) => cur?.filter((x) => x.name !== c.name) ?? null);
        toast.success(`Deleted ${c.name}`);
      },
    });

  const newButton = (
    <Button onClick={() => setCreating(true)} disabled={full || !collections} title={full ? 'Collection limit reached' : undefined}>
      <Plus className="h-4 w-4" aria-hidden />
      New collection
    </Button>
  );

  return (
    <section className="space-y-4" aria-labelledby="collections-heading">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="collections-heading" className="text-base font-semibold">Collections</h2>
          <p className="text-sm text-muted-foreground">
            Each collection is like a table: it holds one kind of record.
            {collections && <> {collections.length} of {limit} used.</>}
          </p>
        </div>
        {newButton}
      </div>
      {full && <p className="text-sm text-muted-foreground">You have reached the limit. Delete a collection to make another.</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!collections && !error && <p className="text-sm text-muted-foreground">Loading…</p>}
      {collections?.length === 0 && (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
          <Table2 className="h-8 w-8 text-muted-foreground" aria-hidden />
          <div>
            <p className="font-medium">No collections yet</p>
            <p className="text-sm text-muted-foreground">Start from a template like Notes or a Todo list. It takes a few seconds.</p>
          </div>
          {newButton}
        </div>
      )}
      {collections && collections.length > 0 && (
        <ul className="divide-y rounded-lg border">
          {collections.map((c) => (
            <li key={c.name} className="flex items-center gap-3 p-3">
              <Link
                href={`/dashboard/database/${encodeURIComponent(c.name)}`}
                className="group flex min-w-0 flex-1 items-center gap-3 rounded-md focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Table2 className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium group-hover:underline underline-offset-4">{c.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    <span className="font-mono">{c.fullName}</span> · {c.fields.length} {c.fields.length === 1 ? 'field' : 'fields'}
                  </span>
                </span>
                <Badge variant="secondary" className="hidden sm:inline-flex">{presetLabel(c.preset)}</Badge>
                <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden />
              </Link>
              <Button variant="ghost" size="icon-xs" aria-label={`Delete ${c.name}`} onClick={() => askDelete(c)}>
                <Trash2 aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>New collection</DialogTitle>
            <DialogDescription>Pick a template, then change anything you like.</DialogDescription>
          </DialogHeader>
          {creating && collections && (
            <NewCollectionForm
              handle={handle}
              collections={collections}
              onCreated={(c) => {
                onChange((cur) => [...(cur ?? []), c]);
                setCreating(false);
              }}
            />
          )}
        </DialogContent>
      </Dialog>
      {ask && <ConfirmDialog {...ask} onClose={() => setAsk(null)} />}
    </section>
  );
}

// Field rows only need keys that are unique on the page.
let lastFieldKey = 0;
const nextFieldKey = (): number => ++lastFieldKey;

interface FieldRow {
  key: number;
  name: string;
  type: DatabaseFieldType;
  required: boolean;
  values: string;
  target: string;
}

function NewCollectionForm({
  handle,
  collections,
  onCreated,
}: {
  handle: string;
  collections: DatabaseCollection[];
  onCreated: (c: DatabaseCollection) => void;
}): React.ReactElement {
  const toRows = (t: CollectionTemplate): FieldRow[] =>
    t.fields.map((f) => ({ key: nextFieldKey(), name: f.name, type: f.type, required: f.required, values: f.values ?? '', target: '' }));
  const blankRow = (): FieldRow => ({ key: nextFieldKey(), name: '', type: 'text', required: false, values: '', target: '' });
  const taken = new Set(collections.map((c) => c.name));
  // A template whose name is taken still fills the fields; the name is left for the user to pick.
  const nameFor = (t: CollectionTemplate): string => (taken.has(t.name) ? '' : t.name);

  const [template, setTemplate] = useState(TEMPLATES[0].id);
  const [name, setName] = useState(() => nameFor(TEMPLATES[0]));
  const [preset, setPreset] = useState<DatabasePreset>(TEMPLATES[0].preset);
  const [rows, setRows] = useState<FieldRow[]>(() => toRows(TEMPLATES[0]));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pickTemplate = (t: CollectionTemplate): void => {
    setTemplate(t.id);
    setName(nameFor(t));
    setPreset(t.preset);
    setRows(toRows(t));
  };

  const nameError =
    name === ''
      ? null
      : name === 'users'
        ? '"users" is taken by your app\'s sign-ins.'
        : taken.has(name)
          ? 'You already have a collection with this name.'
          : !COLLECTION_NAME_PATTERN.test(name)
            ? 'Start with a letter; use lowercase letters, digits or _ (30 at most).'
            : null;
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
      toast.success(`Created ${name}`);
    } catch (err) {
      setError(failureMessage(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="mt-4 space-y-6" noValidate>
      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-medium">1. Start from</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {TEMPLATES.map((t) => (
            <label
              key={t.id}
              className={cn(
                'cursor-pointer rounded-lg border p-3 text-sm transition-colors has-focus-visible:ring-2 has-focus-visible:ring-ring',
                template === t.id ? 'border-primary bg-primary/5' : 'hover:bg-accent',
              )}
            >
              <input type="radio" name="db-template" className="sr-only" checked={template === t.id} onChange={() => pickTemplate(t)} />
              <span className="block font-medium">{t.label}</span>
              <span className="block text-xs text-muted-foreground">{t.description}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="space-y-1.5">
        <Label htmlFor="db-collection-name">2. Name</Label>
        <Input
          id="db-collection-name"
          value={name}
          onChange={(e) => setName(e.target.value.trim().toLowerCase())}
          maxLength={30}
          autoComplete="off"
          placeholder="e.g. notes"
          {...CODE_FIELD_PROPS}
          aria-invalid={nameError !== null}
          aria-describedby="db-collection-name-hint"
        />
        <p id="db-collection-name-hint" className={nameError ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
          {nameError ?? <>In your code it is called <code>{handle}_{name || 'notes'}</code>.</>}
        </p>
      </div>

      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-medium">3. Who can see and change it</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {PRESETS.map((p) => (
            <label
              key={p.value}
              className={cn(
                'cursor-pointer rounded-lg border p-3 text-sm transition-colors has-focus-visible:ring-2 has-focus-visible:ring-ring',
                preset === p.value ? 'border-primary bg-primary/5' : 'hover:bg-accent',
              )}
            >
              <input type="radio" name="db-preset" className="sr-only" checked={preset === p.value} onChange={() => setPreset(p.value)} />
              <span className="block font-medium">{p.label}</span>
              <span className="block text-xs text-muted-foreground">{p.help}</span>
              <span className="mt-1 block text-xs italic text-muted-foreground">e.g. {p.example}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="mb-1 text-sm font-medium">4. Fields</legend>
        <p className="text-xs text-muted-foreground">The pieces of information each record holds, like columns in a table. An id and the created date are added for you.</p>
        {rows.map((r, i) => {
          const n = i + 1;
          return (
            <div key={r.key} className="grid gap-2 rounded-md border p-3 sm:grid-cols-[1fr_11rem_auto_auto] sm:items-end">
              <div className="space-y-1">
                <Label htmlFor={`db-field-name-${r.key}`} className="text-xs">Field {n} name</Label>
                <Input id={`db-field-name-${r.key}`} value={r.name} placeholder="e.g. title" autoComplete="off" {...CODE_FIELD_PROPS} onChange={(e) => update(r.key, { name: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`db-field-type-${r.key}`} className="text-xs">Field {n} kind</Label>
                <select id={`db-field-type-${r.key}`} value={r.type} className={SELECT_CLASS} onChange={(e) => update(r.key, { type: e.target.value as DatabaseFieldType })}>
                  {FIELD_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                </select>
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
              {r.type === 'select' && (
                <div className="space-y-1 sm:col-span-4">
                  <Label htmlFor={`db-field-values-${r.key}`} className="text-xs">Field {n} choices, separated by commas</Label>
                  <Input id={`db-field-values-${r.key}`} value={r.values} placeholder="draft, published" onChange={(e) => update(r.key, { values: e.target.value })} />
                </div>
              )}
              {r.type === 'relation' && (
                <div className="space-y-1 sm:col-span-4">
                  <Label htmlFor={`db-field-target-${r.key}`} className="text-xs">Field {n} links to</Label>
                  <select id={`db-field-target-${r.key}`} value={r.target} className={SELECT_CLASS} onChange={(e) => update(r.key, { target: e.target.value })}>
                    <option value="" disabled>{collections.length ? 'Choose a collection' : 'Make another collection first'}</option>
                    {collections.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
                  </select>
                </div>
              )}
            </div>
          );
        })}
        <Button variant="outline" size="sm" onClick={() => setRows((cur) => [...cur, blankRow()])}>
          <Plus aria-hidden />Add field
        </Button>
      </fieldset>

      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end">
        <Button type="submit" disabled={pending || !name || nameError !== null}>
          {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
          Create collection
        </Button>
      </div>
    </form>
  );
}
