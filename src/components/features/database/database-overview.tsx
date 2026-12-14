'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { CheckCircle2, Circle, Database, Loader2, Plug, Table2, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { CopyValue } from '@/components/ui/copy-value';
import { Input, CODE_FIELD_PROPS } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiRequest, failureMessage } from '@/lib/api-request';
import { getClientSession } from '@/lib/client-session';
import { cn } from '@/lib/utils';
import type { DatabaseAppUser, DatabaseCollection, DatabaseStatus } from '@/types/database.types';
import type { Page } from '@/lib/pagination';
import { HANDLE_PATTERN, connectSteps, suggestHandle } from './shared';
import { CodeBlock } from './code-block';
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
        <h1 className="text-2xl font-bold">Database</h1>
        <p className="text-sm text-muted-foreground">Save your app&apos;s data and let its users sign up, without running a server.</p>
      </div>
      {!status.available ? (
        <p className="text-sm text-muted-foreground">Databases are not set up on this server.</p>
      ) : !status.enabled || !status.handle ? (
        <WelcomeCard onEnabled={setStatus} />
      ) : (
        <DatabaseWorkspace handle={status.handle} url={status.url} limit={status.collectionLimit} />
      )}
    </div>
  );
}

const WELCOME_STEPS = [
  { icon: Database, title: 'Name your database', text: 'A short name that goes in front of everything you create.' },
  { icon: Table2, title: 'Make a collection', text: 'Like a table in a spreadsheet: notes, todos, posts…' },
  { icon: Plug, title: 'Connect your app', text: 'Copy a few lines of code and your app saves data.' },
];

function WelcomeCard({ onEnabled }: { onEnabled: (status: DatabaseStatus) => void }): React.ReactElement {
  const [handle, setHandle] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Prefill once from the email, unless the user already started typing.
  const touched = useRef(false);
  const invalid = handle !== '' && !HANDLE_PATTERN.test(handle);

  useEffect(() => {
    getClientSession()
      .then((s) => {
        if (!touched.current) setHandle(suggestHandle(s?.email));
      })
      // No suggestion is fine: the field just starts empty.
      .catch(() => {});
  }, []);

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
        <CardTitle>Get a database for your apps</CardTitle>
        <CardDescription>Free, hosted by Entrify. It takes three steps.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <ol className="grid gap-3 sm:grid-cols-3">
          {WELCOME_STEPS.map((step, i) => (
            <li key={step.title} className="rounded-lg border p-3">
              <step.icon className="mb-2 h-5 w-5 text-primary" aria-hidden />
              <p className="text-sm font-medium">{i + 1}. {step.title}</p>
              <p className="text-xs text-muted-foreground">{step.text}</p>
            </li>
          ))}
        </ol>
        <form onSubmit={(e) => void submit(e)} className="space-y-3 max-w-sm" noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="db-handle">Database name</Label>
            <Input
              id="db-handle"
              value={handle}
              onChange={(e) => {
                touched.current = true;
                setHandle(e.target.value.trim().toLowerCase());
              }}
              maxLength={20}
              autoComplete="off"
              {...CODE_FIELD_PROPS}
              aria-invalid={invalid}
              aria-describedby="db-handle-hint"
            />
            <p id="db-handle-hint" className={invalid ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
              {invalid ? (
                '3–20 lowercase letters or digits, no spaces or symbols.'
              ) : (
                <>Your collections will be called <code>{handle || 'name'}_notes</code>, <code>{handle || 'name'}_users</code>… You can&apos;t change it later.</>
              )}
            </p>
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button type="submit" disabled={pending || !HANDLE_PATTERN.test(handle)}>
            {pending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
            Create my database
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

type Tab = 'collections' | 'users' | 'connect';
const TABS: Array<{ id: Tab; label: string; icon: typeof Table2 }> = [
  { id: 'collections', label: 'Collections', icon: Table2 },
  { id: 'users', label: 'App users', icon: Users },
  { id: 'connect', label: 'Connect app', icon: Plug },
];

function DatabaseWorkspace({ handle, url, limit }: { handle: string; url: string | null; limit: number }): React.ReactElement {
  const [tab, setTab] = useState<Tab>('collections');
  const [creating, setCreating] = useState(false);
  const [collections, setCollections] = useState<DatabaseCollection[] | null>(null);
  const [collectionsError, setCollectionsError] = useState<string | null>(null);
  const [appUserCount, setAppUserCount] = useState<number | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    apiRequest<DatabaseCollection[]>('/api/database/collections', { signal })
      .then(setCollections)
      .catch((e: unknown) => !signal.aborted && setCollectionsError(failureMessage(e)));
    apiRequest<Page<DatabaseAppUser>>('/api/database/users?page=1&pageSize=1', { signal })
      .then((page) => setAppUserCount(page.total))
      // Only the checklist uses it; the step just stays unticked.
      .catch(() => {});
    return () => controller.abort();
  }, []);

  // Arrow keys move between tabs, as in the WAI-ARIA tabs pattern.
  const onTabKey = (e: React.KeyboardEvent, i: number): void => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    const next = (i + step + TABS.length) % TABS.length;
    setTab(TABS[next].id);
    tabRefs.current[next]?.focus();
  };

  return (
    <div className="space-y-6">
      <GettingStarted
        hasCollection={(collections?.length ?? 0) > 0}
        hasAppUser={(appUserCount ?? 0) > 0}
        onGo={(t) => {
          setTab(t);
          if (t === 'collections') setCreating(true);
        }}
        loading={collections === null || appUserCount === null}
      />
      <div role="tablist" aria-label="Database sections" className="flex gap-1 overflow-x-auto border-b">
        {TABS.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => { tabRefs.current[i] = el; }}
            role="tab"
            id={`db-tab-${t.id}`}
            aria-selected={tab === t.id}
            // Only the open panel is rendered, so only its tab points at it.
            aria-controls={tab === t.id ? `db-panel-${t.id}` : undefined}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
            onKeyDown={(e) => onTabKey(e, i)}
            className={cn(
              '-mb-px flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
              tab === t.id ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            <t.icon className="h-4 w-4" aria-hidden />
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`db-panel-${tab}`} aria-labelledby={`db-tab-${tab}`}>
        {tab === 'collections' && (
          <CollectionsSection
            handle={handle}
            limit={limit}
            collections={collections}
            error={collectionsError}
            onChange={setCollections}
            creating={creating}
            onCreatingChange={setCreating}
          />
        )}
        {tab === 'users' && <AppUsersSection handle={handle} />}
        {tab === 'connect' && <ConnectGuide url={url} handle={handle} collections={collections} />}
      </div>
    </div>
  );
}

function GettingStarted({
  hasCollection,
  hasAppUser,
  onGo,
  loading,
}: {
  hasCollection: boolean;
  hasAppUser: boolean;
  onGo: (tab: Tab) => void;
  loading: boolean;
}): React.ReactElement | null {
  if (loading || (hasCollection && hasAppUser)) return null;
  const steps: Array<{ done: boolean; label: string; action?: { label: string; tab: Tab } }> = [
    { done: true, label: 'Create your database' },
    { done: hasCollection, label: 'Make your first collection', action: { label: 'New collection', tab: 'collections' } },
    { done: hasAppUser, label: 'Connect your app and sign up a first user', action: { label: 'Show me how', tab: 'connect' } },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  return (
    <Card className="border-primary/30 bg-primary/5">
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Getting started</CardTitle>
        <CardDescription>{doneCount} of {steps.length} done</CardDescription>
      </CardHeader>
      <CardContent>
        <ol className="space-y-2">
          {steps.map(({ done, label, action }) => (
            <li key={label} className="flex flex-wrap items-center gap-2 text-sm">
              {done ? <CheckCircle2 className="h-4 w-4 text-primary" aria-hidden /> : <Circle className="h-4 w-4 text-muted-foreground" aria-hidden />}
              <span className={done ? 'text-muted-foreground line-through' : 'font-medium'}>{label}</span>
              <span className="sr-only">{done ? '(done)' : '(to do)'}</span>
              {!done && action && (
                <Button variant="link" size="sm" className="h-auto p-0" onClick={() => onGo(action.tab)}>
                  {action.label} →
                </Button>
              )}
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

function ConnectGuide({
  url,
  handle,
  collections,
}: {
  url: string | null;
  handle: string;
  collections: DatabaseCollection[] | null;
}): React.ReactElement {
  if (!url) return <p className="text-sm text-muted-foreground">The database address is not set on this server.</p>;
  const first = collections?.[0] ?? null;
  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">Connect app</h2>
        <p className="text-sm text-muted-foreground">
          Your app talks to the database with the free PocketBase library. Follow these steps in your app&apos;s code.
          {!first && <> The examples use <code>{handle}_notes</code>; make a collection first and they will use yours.</>}
        </p>
      </div>
      <CopyValue label="Database address" value={url} />
      <ol className="space-y-4">
        {connectSteps(url, handle, first).map((step, i) => (
          <li key={step.title} className="space-y-2">
            <p className="text-sm font-medium">
              <span className="mr-2 inline-flex h-5 w-5 items-center justify-center rounded-full bg-primary text-xs text-primary-foreground">{i + 1}</span>
              {step.title}
            </p>
            <CodeBlock code={step.code} label={`Step ${i + 1} code`} />
          </li>
        ))}
      </ol>
    </div>
  );
}
