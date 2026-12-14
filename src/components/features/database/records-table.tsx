'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Pagination } from '@/components/ui/pagination';
import { ConfirmDialog, type ConfirmAsk } from '@/components/ui/confirm-dialog';
import { usePaginatedList } from '@/hooks/use-paginated-list';
import { apiRequest, failureMessage } from '@/lib/api-request';
import { TITLE_SUFFIX } from '@/lib/json-ld';
import type { DatabaseCollection } from '@/types/database.types';
import { presetLabel } from './shared';

const MAX_CELL_CHARS = 80;

/** Any record value as one line of text: JSON for objects, cut to MAX_CELL_CHARS. */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return text.length > MAX_CELL_CHARS ? `${text.slice(0, MAX_CELL_CHARS - 1)}…` : text;
}

export function RecordsTable({ name }: { name: string }): React.ReactElement {
  const base = `/api/database/collections/${encodeURIComponent(name)}`;
  const [collection, setCollection] = useState<DatabaseCollection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<ConfirmAsk | null>(null);
  const list = usePaginatedList<Record<string, unknown>>(`${base}/records`);

  useEffect(() => {
    // A late answer for the previous collection must not overwrite this one.
    let current = true;
    apiRequest<DatabaseCollection[]>('/api/database/collections')
      .then((all) => {
        if (!current) return;
        const found = all.find((c) => c.name === name);
        if (found) setCollection(found);
        else setError('This collection does not exist.');
      })
      .catch((e: unknown) => current && setError(failureMessage(e)));
    return () => {
      current = false;
    };
  }, [name]);

  const back = <Link href="/dashboard/database" className="text-sm text-muted-foreground hover:text-foreground">← Database</Link>;
  if (error) return <div className="space-y-2">{back}<h1 className="sr-only">{name}</h1><p className="text-sm text-destructive" role="alert">{error}</p></div>;
  if (!collection) return <p className="text-sm text-muted-foreground">Loading…</p>;

  const columns = ['id', ...collection.fields.map((f) => f.name), 'created'];
  const askDelete = (id: string): void =>
    setAsk({
      title: 'Delete this record?',
      description: <>Record <code>{id}</code> is deleted for good.</>,
      confirmLabel: 'Delete record',
      destructive: true,
      onConfirm: async () => {
        await apiRequest(`${base}/records/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await list.reload({ silent: true });
      },
    });

  return (
    <div className="space-y-4">
      <title>{`${collection.fullName}${TITLE_SUFFIX}`}</title>
      <div className="space-y-1">
        {back}
        <h1 className="text-xl font-semibold tracking-tight break-all">{collection.fullName}</h1>
        <p className="text-sm text-muted-foreground">{presetLabel(collection.preset)} · read-only view</p>
      </div>
      {list.error && <p role="alert" className="text-sm text-destructive">{list.error}</p>}
      <div className="relative overflow-x-auto">
        <table className="w-full text-sm border-collapse">
          <caption className="sr-only">Records in {collection.fullName}</caption>
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              {columns.map((c) => <th key={c} className="pb-2 pr-4 whitespace-nowrap">{c}</th>)}
              <th className="pb-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((record) => {
              const id = String(record.id);
              return (
                <tr key={id} className="border-b align-top">
                  {columns.map((c) => <td key={c} className="py-2 pr-4 font-mono text-xs whitespace-nowrap">{cellText(record[c])}</td>)}
                  <td className="py-2 text-right">
                    <Button variant="ghost" size="icon-xs" aria-label={`Delete record ${id}`} onClick={() => askDelete(id)}>
                      <Trash2 aria-hidden />
                    </Button>
                  </td>
                </tr>
              );
            })}
            {list.items.length === 0 && !list.loading && (
              <tr>
                <td colSpan={columns.length + 1} className="py-8 text-center text-muted-foreground">No records yet. Records your app saves show up here.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {list.items.length > 0 && <Pagination {...list} onPageChange={list.setPage} />}
      {ask && <ConfirmDialog {...ask} onClose={() => setAsk(null)} />}
    </div>
  );
}
