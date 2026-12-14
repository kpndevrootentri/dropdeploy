'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { CopyValue } from '@/components/ui/copy-value';
import { Input, CODE_FIELD_PROPS } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiRequest, failureMessage } from '@/lib/api-request';
import type { DatabaseStatus } from '@/types/database.types';
import { HANDLE_PATTERN } from './shared';
import { CollectionsSection } from './collections-section';
import { AppUsersSection } from './app-users-section';

export function DatabaseOverview(): React.ReactElement {
  const [status, setStatus] = useState<DatabaseStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<DatabaseStatus>('/api/database').then(setStatus).catch((e: unknown) => setError(failureMessage(e)));
  }, []);

  if (error) return <><h1 className="sr-only">Database</h1><p className="text-sm text-destructive" role="alert">{error}</p></>;
  if (!status) return <p className="text-sm text-muted-foreground">Loading…</p>;

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Database</h1>
        <p className="text-sm text-muted-foreground">Collections and sign-in for your apps, hosted by Entrify.</p>
      </div>
      {!status.available ? (
        <p className="text-sm text-muted-foreground">Databases are not set up on this server.</p>
      ) : !status.enabled || !status.handle ? (
        <EnableDatabaseForm onEnabled={setStatus} />
      ) : (
        <>
          {status.url && <ConnectCard url={status.url} handle={status.handle} />}
          <CollectionsSection handle={status.handle} limit={status.collectionLimit} />
          <AppUsersSection handle={status.handle} />
        </>
      )}
    </div>
  );
}

function EnableDatabaseForm({ onEnabled }: { onEnabled: (status: DatabaseStatus) => void }): React.ReactElement {
  const [handle, setHandle] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invalid = handle !== '' && !HANDLE_PATTERN.test(handle);

  const submit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!HANDLE_PATTERN.test(handle)) return;
    setPending(true);
    setError(null);
    try {
      onEnabled(await apiRequest<DatabaseStatus>('/api/database', { method: 'POST', body: { handle } }));
      toast.success('Your database is ready');
    } catch (err) {
      setError(failureMessage(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Enable your database</CardTitle>
        <CardDescription>
          Everyone shares one database server. Your collections are named <code>&lt;handle&gt;_…</code>, and your
          app&apos;s users sign up into <code>&lt;handle&gt;_users</code>.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={(e) => void submit(e)} className="space-y-3 max-w-sm" noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="db-handle">Handle</Label>
            <Input
              id="db-handle"
              value={handle}
              onChange={(e) => setHandle(e.target.value.trim())}
              maxLength={20}
              autoComplete="off"
              {...CODE_FIELD_PROPS}
              aria-invalid={invalid}
              aria-describedby="db-handle-hint"
            />
            <p id="db-handle-hint" className={invalid ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
              3–20 lowercase letters or digits. You choose it once, and it appears in your code.
            </p>
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button type="submit" disabled={pending || !HANDLE_PATTERN.test(handle)}>
            {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
            Enable database
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function ConnectCard({ url, handle }: { url: string; handle: string }): React.ReactElement {
  const snippet = `import PocketBase from 'pocketbase';

const pb = new PocketBase('${url}');
await pb.collection('${handle}_users').authWithPassword(email, password);
const list = await pb.collection('${handle}_notes').getList(1, 20);`;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Connect</CardTitle>
        <CardDescription>
          Use the PocketBase JS SDK. Collection names in your code include your handle, e.g. <code>{handle}_notes</code>.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <CopyValue label="Database URL" value={url} />
        <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 text-xs" aria-label="JavaScript example">
          <code>{snippet}</code>
        </pre>
      </CardContent>
    </Card>
  );
}
