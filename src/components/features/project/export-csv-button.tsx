'use client';

import { useState } from 'react';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { fetchOrLogin } from '@/lib/fetch-or-login';
import { NETWORK_ERROR } from '@/lib/utils';

/** Downloads the shown range's views per day as CSV; an error reply is shown, not saved as the file. */
export function ExportCsvButton({ projectId, days }: { projectId: string; days: number }): React.ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetchOrLogin(`/api/projects/${projectId}/analytics/export?days=${days}`).catch(() => {
        throw new Error(NETWORK_ERROR);
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error?.message ?? `Export failed (${res.status})`);
      }
      const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? `analytics-${days}d.csv`;
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
      // After the click has started the download.
      setTimeout(() => URL.revokeObjectURL(url));
    } catch (err) {
      setError(err instanceof Error ? err.message : NETWORK_ERROR);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-2">
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
      <Button variant="outline" size="xs" onClick={download} disabled={busy}>
        <Download aria-hidden="true" /> Export CSV
      </Button>
    </div>
  );
}
