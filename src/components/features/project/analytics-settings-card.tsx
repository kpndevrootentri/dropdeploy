'use client';

import { useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { apiRequest, failureMessage } from '@/lib/api-request';
import { cn } from '@/lib/utils';
import type { ProjectDetail } from './types';

type Mode = ProjectDetail['analytics'];

const MODES: { value: Mode; label: string; hint: string }[] = [
  { value: 'full', label: 'Full', hint: 'Everything Entrify can measure for this site.' },
  { value: 'server', label: 'Server only', hint: 'Only what the server sees as pages are served; nothing is added to your pages.' },
  { value: 'off', label: 'Off', hint: 'Nothing is recorded for this site.' },
];

/** Saves on change; the select goes back to the saved mode if the save fails. */
export function AnalyticsSettingsCard({ projectId, mode, onUpdated }: {
  projectId: string;
  mode: Mode;
  onUpdated: () => void;
}): React.ReactElement {
  const [value, setValue] = useState(mode);
  const [synced, setSynced] = useState(mode);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (synced !== mode) {
    setSynced(mode);
    setValue(mode);
  }

  const save = async (next: Mode): Promise<void> => {
    setValue(next);
    setError(null);
    setSaving(true);
    try {
      await apiRequest(`/api/projects/${projectId}`, { method: 'PATCH', body: { analytics: next }, fallback: 'Failed to update' });
      onUpdated();
    } catch (err) {
      setValue(mode);
      setError(failureMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="text-base">Visitor analytics</CardTitle>
        <CardDescription>
          Cookieless counts of views, visitors and where they came from, shown under Analytics. No IP address or
          lasting visitor ID is stored.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-1.5">
        <Label htmlFor="analytics-mode" className="text-xs">Analytics</Label>
        <select
          id="analytics-mode"
          value={value}
          disabled={saving}
          aria-describedby="analytics-mode-hint"
          onChange={(e) => { void save(e.target.value as Mode); }}
          className={cn(
            'flex h-8 w-full max-w-[220px] rounded-md border border-input bg-background px-3 text-base md:text-sm',
            'ring-offset-background focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
          )}
        >
          {MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
        <p id="analytics-mode-hint" className="text-xs text-muted-foreground">
          {MODES.find((m) => m.value === value)?.hint}
        </p>
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      </CardContent>
    </Card>
  );
}
