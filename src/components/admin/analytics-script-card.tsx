'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { apiRequest, failureMessage } from '@/lib/api-request';

interface ScriptStats {
  scriptEnabled: boolean;
  full: number;
  server: number;
  off: number;
  cappedToday: number | null;
  dailyCap: number;
}

/** The visitor analytics page script across live sites, for the admin analytics page. */
export function AnalyticsScriptCard(): React.ReactElement {
  const [stats, setStats] = useState<ScriptStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    apiRequest<ScriptStats>('/api/admin/analytics/script', { signal: controller.signal })
      .then((next) => { if (!controller.signal.aborted) setStats(next); })
      .catch((err) => { if (!controller.signal.aborted) setError(failureMessage(err)); });
    return () => controller.abort();
  }, []);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle as="h2" className="text-base">Visitor analytics script</CardTitle>
        <CardDescription>
          Live sites by analytics setting. The script is{' '}
          {stats ? (stats.scriptEnabled ? 'on' : 'off') : '…'} platform-wide (<Link href="/dashboard/admin/settings" className="underline">settings</Link>).
        </CardDescription>
      </CardHeader>
      <CardContent>
        {error ? (
          <p className="text-sm text-destructive" role="alert">{error}</p>
        ) : !stats ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
            <div><dt className="text-xs text-muted-foreground">Script on (full)</dt><dd className="font-semibold tabular-nums">{stats.full.toLocaleString()}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Server only</dt><dd className="font-semibold tabular-nums">{stats.server.toLocaleString()}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Analytics off</dt><dd className="font-semibold tabular-nums">{stats.off.toLocaleString()}</dd></div>
            <div>
              <dt className="text-xs text-muted-foreground">Hit the {stats.dailyCap.toLocaleString()} event cap today</dt>
              <dd className="font-semibold tabular-nums">{stats.cappedToday === null ? '—' : stats.cappedToday.toLocaleString()}</dd>
            </div>
          </dl>
        )}
      </CardContent>
    </Card>
  );
}
