'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Database } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { apiRequest } from '@/lib/api-request';
import { getClientSession } from '@/lib/client-session';
import type { DatabaseStatus } from '@/types/database.types';

/** Points users who may use databases at the Database page; renders nothing for anyone else. */
export function DatabaseCard(): React.ReactElement | null {
  const [enabled, setEnabled] = useState<boolean | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    getClientSession()
      .then(async (s) => {
        if (!s?.database) return;
        const status = await apiRequest<DatabaseStatus>('/api/database', { signal: controller.signal });
        if (status.available) setEnabled(status.enabled);
      })
      // A hint, not a feature: on failure the card just stays hidden.
      .catch(() => {});
    return () => controller.abort();
  }, []);

  if (enabled === null) return null;
  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-card p-4 sm:flex-row sm:items-center">
      <Database className="h-6 w-6 shrink-0 text-primary" aria-hidden />
      <div className="flex-1">
        <p className="font-medium">{enabled ? 'Your database' : 'Need to save data in your app?'}</p>
        <p className="text-sm text-muted-foreground">
          {enabled ? 'Manage your collections and app users.' : 'Get a free database with sign-up and login built in. No server needed.'}
        </p>
      </div>
      <Button variant={enabled ? 'outline' : 'default'} asChild>
        <Link href="/dashboard/database">
          {enabled ? 'Open database' : 'Get started'}
          <ArrowRight className="h-4 w-4" aria-hidden />
        </Link>
      </Button>
    </div>
  );
}
