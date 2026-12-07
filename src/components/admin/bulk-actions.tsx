'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ConfirmDialog, type ConfirmAsk } from '@/components/ui/confirm-dialog';
import { apiRequest } from '@/lib/api-request';
import type { CleanupResult } from '@/services/admin/admin-tools.service';

/** Summarises a bulk run; failures name the item so the admin can follow up. */
function report(results: CleanupResult[], label: (id: string) => string, verb: string): void {
  const failed = results.filter((r) => !r.ok);
  if (failed.length === 0) {
    toast.success(`${verb} ${results.length}`);
    return;
  }
  toast.error(`${failed.length} of ${results.length} failed`, {
    description: failed.map((r) => `${label(r.id)}: ${r.error}`).join('\n'),
    duration: 15_000,
  });
}

function Bar({ count, onClear, children }: { count: number; onClear: () => void; children: React.ReactNode }): React.ReactElement | null {
  if (count === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
      <span className="font-medium">{count} selected</span>
      {children}
      <Button type="button" variant="ghost" size="sm" onClick={onClear}>Clear</Button>
    </div>
  );
}

type SetSelected = (next: Set<string>) => void;

export function SelectAllCheckbox({ ids, selected, onChange }: { ids: string[]; selected: Set<string>; onChange: SetSelected }): React.ReactElement {
  const all = ids.length > 0 && ids.every((id) => selected.has(id));
  return <input type="checkbox" aria-label="Select all" checked={all} onChange={() => onChange(all ? new Set() : new Set(ids))} />;
}

export function RowCheckbox({ id, label, selected, onChange }: { id: string; label: string; selected: Set<string>; onChange: SetSelected }): React.ReactElement {
  return (
    <input
      type="checkbox"
      aria-label={`Select ${label}`}
      checked={selected.has(id)}
      onChange={() => {
        const next = new Set(selected);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        onChange(next);
      }}
    />
  );
}

/** Only the items that failed stay selected, so the admin can retry or follow up on them. */
const failedIds = (results: CleanupResult[]): Set<string> => new Set(results.filter((r) => !r.ok).map((r) => r.id));

type BulkAction = 'stop' | 'redeploy' | 'delete';
const CONFIRM_WORD = 'DELETE';
/** The server's cap for a project bulk run (each item waits on the worker). */
const MAX_PROJECTS = 50;

export function ProjectBulkBar({
  selected,
  names,
  onChange,
  onDone,
}: {
  selected: string[];
  names: Map<string, string>;
  onChange: SetSelected;
  onDone: () => void;
}): React.ReactElement | null {
  const [asking, setAsking] = useState<BulkAction | null>(null);
  const label = (id: string): string => names.get(id) ?? id;
  const tooMany = selected.length > MAX_PROJECTS;
  const tooManyTitle = tooMany ? `At most ${MAX_PROJECTS} at a time` : undefined;
  const count = selected.length;

  /** Throws on failure, so the dialog shows it. */
  const run = async (action: BulkAction, verb: string, typed?: string): Promise<void> => {
    const results = await apiRequest<CleanupResult[]>(`/api/admin/projects/bulk/${action}`, {
      method: 'POST',
      body: { projectIds: selected, ...(action === 'delete' ? { confirm: typed } : {}) },
    });
    report(results, label, verb);
    onChange(failedIds(results));
    onDone();
  };

  const dialogs: Record<BulkAction, ConfirmAsk> = {
    stop: {
      title: `Stop ${count} project container(s)?`,
      description: 'The sites go offline until an admin restarts them.',
      confirmLabel: `Stop ${count}`,
      destructive: true,
      onConfirm: () => run('stop', 'Stopped'),
    },
    redeploy: {
      title: `Rebuild and redeploy ${count} project(s)?`,
      description: 'Builds queue one after another.',
      confirmLabel: `Redeploy ${count}`,
      onConfirm: () => run('redeploy', 'Queued'),
    },
    delete: {
      title: `Delete ${count} project(s)?`,
      description: 'Each project, its container, images, data volume and every deployment are removed for good.',
      confirmLabel: `Delete ${count}`,
      destructive: true,
      confirmWord: CONFIRM_WORD,
      onConfirm: (typed) => run('delete', 'Deleted', typed),
    },
  };

  return (
    <>
      <Bar count={count} onClear={() => onChange(new Set())}>
        <Button type="button" variant="outline" size="sm" disabled={tooMany} title={tooManyTitle} onClick={() => setAsking('stop')}>
          Stop
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={tooMany} title={tooManyTitle} onClick={() => setAsking('redeploy')}>
          Redeploy
        </Button>
        <Button type="button" variant="destructive" size="sm" disabled={tooMany} title={tooManyTitle} onClick={() => setAsking('delete')}>
          Delete
        </Button>
      </Bar>

      {asking && (
        <ConfirmDialog {...dialogs[asking]} onClose={() => setAsking(null)}>
          <ul className="mt-3 max-h-40 overflow-y-auto rounded-md bg-muted p-2 text-xs">
            {selected.map((id) => <li key={id}>{label(id)}</li>)}
          </ul>
        </ConfirmDialog>
      )}
    </>
  );
}

export function UserBulkQuotaBar({
  selected,
  emails,
  onChange,
  onDone,
}: {
  selected: string[];
  emails: Map<string, string>;
  onChange: SetSelected;
  onDone: () => void;
}): React.ReactElement | null {
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState('');
  const [domains, setDomains] = useState('');
  const [saving, setSaving] = useState(false);

  const save = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setSaving(true);
    try {
      const results = await apiRequest<CleanupResult[]>('/api/admin/users/bulk-quota', {
        method: 'POST',
        body: {
          userIds: selected,
          ...(projects !== '' ? { projectQuota: Number(projects) } : {}),
          ...(domains !== '' ? { domainQuota: Number(domains) } : {}),
        },
      });
      report(results, (id) => emails.get(id) ?? id, 'Updated');
      setOpen(false);
      onChange(failedIds(results));
      onDone();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Bar count={selected.length} onClear={() => onChange(new Set())}>
        <Button type="button" variant="outline" size="sm" onClick={() => { setProjects(''); setDomains(''); setOpen(true); }}>
          Set quota
        </Button>
      </Bar>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Set quotas for {selected.length} user(s)</DialogTitle>
            <DialogDescription>Leave a field empty to keep each user&apos;s current value.</DialogDescription>
          </DialogHeader>
          <form id="bulk-quota-form" onSubmit={save} className="space-y-4 pt-2">
            <div className="space-y-2">
              <Label htmlFor="bulk-project-quota">Max projects</Label>
              <Input id="bulk-project-quota" type="number" min={0} step={1} value={projects} onChange={(e) => setProjects(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="bulk-domain-quota">Max custom domains</Label>
              <Input id="bulk-domain-quota" type="number" min={0} step={1} value={domains} onChange={(e) => setDomains(e.target.value)} />
            </div>
          </form>
          <DialogFooter className="pt-4">
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={saving}>Cancel</Button>
            <Button type="submit" form="bulk-quota-form" disabled={saving || (projects === '' && domains === '')}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
