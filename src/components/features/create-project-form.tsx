'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '@/components/ui/button';
import { Input, CODE_FIELD_PROPS } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FRAMEWORK_CONFIG } from '@/components/ui/framework-logo';
import { ReconnectButton, RepoPicker } from '@/components/features/repo-picker';
import { GUIDE_RING } from '@/components/features/first-deploy-guide';
import { CreateAndDeployFooter, OneClickWordPressForm, WordPressLogo } from '@/components/features/one-click-wordpress-form';
import { useCreateAndDeploy } from '@/hooks/use-create-and-deploy';
import { useGitConnect } from '@/hooks/use-git-connect';
import { GitReconnectRequiredError } from '@/lib/errors';
import { apiRequest } from '@/lib/api-request';
import { fetchOrLogin } from '@/lib/fetch-or-login';
import { cn } from '@/lib/utils';
import { sourceOfRepoUrl, type GitSource } from '@/lib/git-url';
import { BranchField, useRepoBranches } from '@/components/features/branch-field';
import { PROJECT_TYPES, type ProjectType as FrameworkType } from '@/types/project.types';
import { Github, Loader2, CheckCircle2, ChevronDown, AlertCircle, Plus, Wand2 } from 'lucide-react';

const LOCKED_STATIC_TYPES = ['STATIC', 'REACT', 'VUE', 'SVELTE'] as const;
const STATIC_CAPABLE_TYPES = [...LOCKED_STATIC_TYPES, 'NEXTJS'] as const;

interface ProviderInfo {
  provider: GitSource;
  username: string;
  avatarUrl: string | null;
}

function GitLabIcon({ size = 16 }: { size?: number }): React.ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
      <path d="M22.65 14.39L12 22.13 1.35 14.39a.84.84 0 0 1-.3-.94l1.22-3.78 2.44-7.51A.42.42 0 0 1 4.82 2a.43.43 0 0 1 .58 0 .42.42 0 0 1 .11.18l2.44 7.49h8.1l2.44-7.51A.42.42 0 0 1 18.6 2a.43.43 0 0 1 .58 0 .42.42 0 0 1 .11.18l2.44 7.51L23 13.45a.84.84 0 0 1-.35.94z" />
    </svg>
  );
}

export interface CreateProjectFormProps {
  onSuccess?: () => void;
  className?: string;
  embedded?: boolean;
  /** Set by the first-deploy guide: hint at, ring and focus the route the user picked. */
  guide?: 'github' | 'url';
}

export function CreateProjectForm({ onSuccess, className, embedded = false, guide }: CreateProjectFormProps): React.ReactElement {
  // 'wordpress': a one-click WordPress site, which needs only a name.
  const [view, setView] = useState<'form' | 'picker' | 'wordpress'>('form');
  const [pickerProvider, setPickerProvider] = useState<GitSource | null>(null);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [showDescription, setShowDescription] = useState(false);
  const [type, setType] = useState<FrameworkType>('STATIC');
  const [useStaticHosting, setUseStaticHosting] = useState(true); // default ON for STATIC
  const [repoUrl, setRepoUrl] = useState('');
  const [selectedRepoName, setSelectedRepoName] = useState('');
  const [branch, setBranch] = useState('main');
  const { branches, url: branchesUrl, loading: branchesLoading, load: loadBranches } = useRepoBranches();
  // The URL the branch list belongs to, and the branch chosen by hand for it, if any.
  const branchUrl = useRef('');
  const branchChosen = useRef(false);
  const chosenBranch = useRef('');
  const { pending, error, setError, createAndDeploy } = useCreateAndDeploy(onSuccess);

  const [detecting, setDetecting] = useState(false);
  const detection = useRef(0);
  const [detectedType, setDetectedType] = useState<FrameworkType | null>(null);
  // Detection refused the stored token: offer the repo picker's Reconnect.
  const [reconnect, setReconnect] = useState<{ message: string; provider: GitSource } | null>(null);

  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [providersLoading, setProvidersLoading] = useState(true);

  const githubRef = useRef<HTMLDivElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const wordpressButtonRef = useRef<HTMLButtonElement>(null);

  const fetchProviders = useCallback(async (): Promise<void> => {
    try {
      setProviders((await apiRequest<ProviderInfo[] | undefined>('/api/git-providers')) ?? []);
    } catch { /* non-fatal */ }
    finally { setProvidersLoading(false); }
  }, []);

  const pickAfterConnect = useCallback((provider: GitSource): void => {
    void fetchProviders().then(() => {
      setPickerProvider(provider);
      setView('picker');
    });
  }, [fetchProviders]);
  const { connecting: connectingProvider, error: connectError, connect: openConnectPopup } = useGitConnect(pickAfterConnect, fetchProviders);

  useEffect(() => {
    void fetchProviders();
  }, [fetchProviders]);

  // Once, on opening: re-running when the providers load would pull focus back
  // from a field the user has moved on to. The dialog's form loads on first use, after
  // the dialog has already focused its Close button, so it takes focus itself.
  useEffect(() => {
    if (guide === 'url' || (embedded && !guide)) urlInputRef.current?.focus();
  }, [guide, embedded]);

  useEffect(() => {
    // The GitHub button only exists once the providers have loaded.
    if (guide === 'github' && !providersLoading) githubRef.current?.querySelector('button')?.focus();
  }, [guide, providersLoading]);

  const openPicker = (provider: GitSource): void => {
    setPickerProvider(provider);
    setView('picker');
  };

  const triggerDetection = useCallback(async (url: string, branchVal: string): Promise<void> => {
    const trimmedUrl = url.trim();
    if (!trimmedUrl) { setReconnect(null); return; }
    // Only the latest detection counts: the branch can change while one is running.
    const run = ++detection.current;
    setDetecting(true);
    try {
      const res = await fetchOrLogin('/api/detect-type', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoUrl: trimmedUrl, branch: branchVal.trim() || 'main' }),
      });
      if (run !== detection.current) return;
      if (!res.ok) {
        const data = await res.json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
        // Replaced only by an answer: hiding it while detecting would drop a click on Reconnect that blurred the URL.
        setReconnect(data?.error?.code === GitReconnectRequiredError.CODE && data.error.message
          ? { message: data.error.message, provider: sourceOfRepoUrl(trimmedUrl) }
          : null);
        return;
      }
      setReconnect(null);
      const data = await res.json() as { data?: { type: FrameworkType; confidence: string; hasStaticExport?: boolean } };
      if (run !== detection.current) return;
      const result = data.data;
      if (result && result.confidence !== 'low') {
        setDetectedType(result.type);
        setType(result.type);
        if (result.type === 'NEXTJS') {
          setUseStaticHosting(result.hasStaticExport ?? false);
        } else {
          setUseStaticHosting((LOCKED_STATIC_TYPES as readonly string[]).includes(result.type));
        }
      }
    } catch { /* non-fatal */ }
    finally { if (run === detection.current) setDetecting(false); }
  }, []);

  /** Lists the URL's branches, selects its default, then detects the framework on the selected branch. */
  const loadRepo = useCallback(async (url: string, branchVal: string): Promise<void> => {
    const trimmedUrl = url.trim();
    if (trimmedUrl === branchUrl.current) { void triggerDetection(trimmedUrl, branchVal); return; }
    let selected = branchVal;
    if (branchUrl.current) {
      branchChosen.current = false;
      selected = 'main';
      setBranch(selected);
    }
    branchUrl.current = trimmedUrl;
    const repo = await loadBranches(trimmedUrl);
    if (branchUrl.current !== trimmedUrl) return;
    if (repo && !branchChosen.current) {
      selected = repo.defaultBranch;
      setBranch(selected);
    }
    // A branch typed or picked while the list loaded is the one to detect on.
    void triggerDetection(trimmedUrl, branchChosen.current ? chosenBranch.current : selected);
  }, [loadBranches, triggerDetection]);

  const chooseBranch = (value: string): void => {
    branchChosen.current = true;
    chosenBranch.current = value;
    setBranch(value);
    // A picked branch is detected at once; a typed one on leaving the field's URL, as before.
    if (branches.includes(value)) void triggerDetection(repoUrl, value);
  };

  // Also on close: a sign-in that finished without its message still replaced the token.
  const detectAfterReconnect = useCallback((): void => {
    void fetchProviders();
    // The lookup that was refused left no list, so ask again.
    branchUrl.current = '';
    void loadRepo(repoUrl, branch);
  }, [fetchProviders, loadRepo, repoUrl, branch]);
  const reconnectFlow = useGitConnect(detectAfterReconnect, detectAfterReconnect);

  const handleRepoSelect = useCallback((repo: { name: string; url: string; defaultBranch: string }): void => {
    const resolvedUrl = repo.url.endsWith('.git') ? repo.url : `${repo.url}.git`;
    setRepoUrl(resolvedUrl);
    setSelectedRepoName(repo.name);
    setBranch(repo.defaultBranch);
    if (!name) setName(repo.name);
    setView('form');
    setPickerProvider(null);
    branchChosen.current = false;
    branchUrl.current = '';
    void loadRepo(resolvedUrl, repo.defaultBranch);
  }, [name, loadRepo]);

  const clearSelectedRepo = (): void => {
    setRepoUrl('');
    setSelectedRepoName('');
    setDetectedType(null);
    setReconnect(null);
    setBranch('main');
    branchUrl.current = '';
    branchChosen.current = false;
    void loadBranches('');
  };

  const handleUrlBlur = useCallback((): void => {
    void loadRepo(repoUrl, branch);
  }, [loadRepo, repoUrl, branch]);

  const handleSubmit = (e: React.FormEvent): void => {
    e.preventDefault();
    setError(null);
    if (name.trim().length < 3) { setError('Project name must be at least 3 characters'); return; }
    if (!repoUrl.trim()) { setError('Repository URL is required'); return; }
    if (branchesLoading) { setError('Still reading the repository’s branches. Try again in a moment.'); return; }
    void createAndDeploy(() => ({
      name: name.trim(),
      description: description.trim() || undefined,
      source: sourceOfRepoUrl(repoUrl.trim()),
      type,
      githubUrl: repoUrl.trim(),
      branch: branch.trim() || 'main',
      useStaticHosting: (STATIC_CAPABLE_TYPES as readonly string[]).includes(type) ? useStaticHosting : undefined,
    }));
  };

  const connectedMap = Object.fromEntries(providers.map((p) => [p.provider, p])) as Record<GitSource, ProviderInfo | undefined>;

  // ── Picker view — renders inline inside the same dialog, no nested modal ──
  if (view === 'picker' && pickerProvider) {
    return (
      <RepoPicker
        provider={pickerProvider}
        onSelect={handleRepoSelect}
        onBack={() => setView('form')}
      />
    );
  }

  // ── Form view ──
  const repoContent = (
    <form onSubmit={handleSubmit} className="flex flex-col gap-7">

      {/* ── Step 1: Repository ── */}
      <section className="space-y-3">
        <StepHeading n={1} label="Repository" />

        {guide && (
          <p className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
            {guide === 'github'
              ? "Use GitHub below: connect your account if you haven't yet, then pick the repository to deploy."
              : "Paste your repository's URL below, give the project a name, then click Create project."}
          </p>
        )}

        {connectError && (
          <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            {connectError}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <div
            ref={githubRef}
            className={cn(guide === 'github' && cn('rounded-lg', GUIDE_RING))}
          >
            <ProviderButton
              label="GitHub"
              icon={<Github className="h-4 w-4" />}
              info={connectedMap['GITHUB'] ?? null}
              loading={providersLoading}
              connecting={connectingProvider === 'GITHUB'}
              onConnect={() => openConnectPopup('GITHUB')}
              onPick={() => openPicker('GITHUB')}
            />
          </div>
          <ProviderButton
            label="GitLab"
            icon={<GitLabIcon size={16} />}
            info={connectedMap['GITLAB'] ?? null}
            loading={providersLoading}
            connecting={connectingProvider === 'GITLAB'}
            onConnect={() => openConnectPopup('GITLAB')}
            onPick={() => openPicker('GITLAB')}
          />
        </div>

        {selectedRepoName ? (
          <div className="flex items-center justify-between rounded-lg border border-primary/30 bg-primary/5 px-3 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-primary" />
              <span className="truncate text-sm font-medium">{selectedRepoName}</span>
            </div>
            <button
              type="button"
              onClick={clearSelectedRepo}
              className="ml-3 shrink-0 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              Change
            </button>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-3">
              <div className="h-px flex-1 bg-border" />
              <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">or paste URL</span>
              <div className="h-px flex-1 bg-border" />
            </div>
            <Input
              ref={urlInputRef}
              type="url"
              value={repoUrl}
              onChange={(e) => setRepoUrl(e.target.value)}
              onBlur={() => { void handleUrlBlur(); }}
              placeholder="https://github.com/username/repo"
              aria-label="Repository URL"
              className={cn(
                'font-mono',
                guide === 'url' && GUIDE_RING,
              )}
            />
          </>
        )}

        {reconnect && (
          <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1">{reconnect.message}</span>
            <ReconnectButton provider={reconnect.provider} gitConnect={reconnectFlow} />
            {reconnectFlow.error && <p className="w-full">{reconnectFlow.error}</p>}
          </div>
        )}

        <button
          type="button"
          ref={wordpressButtonRef}
          onClick={() => { setView('wordpress'); setError(null); }}
          // The two views keep separate request state, so a second create could start while this one runs.
          disabled={pending !== null}
          className={cn(
            'flex w-full items-center gap-3 rounded-lg border border-dashed px-3 py-2.5 text-left transition-colors',
            'hover:border-primary/50 hover:bg-muted/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
            'disabled:pointer-events-none disabled:opacity-50',
          )}
        >
          <WordPressLogo size={20} />
          <span className="min-w-0">
            <span className="block text-sm font-medium">New WordPress site</span>
            <span className="block text-xs text-muted-foreground">No repository needed, just a name</span>
          </span>
        </button>
      </section>

      {/* ── Step 2: Details ── */}
      <section className="space-y-3">
        <StepHeading n={2} label="Details" />

        <div className="grid grid-cols-3 gap-3">
          <div className="col-span-2 space-y-1.5">
            <Label htmlFor="project-name" className="text-xs text-muted-foreground">Name</Label>
            <Input
              id="project-name"
              {...CODE_FIELD_PROPS}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="my-awesome-app"
              minLength={3}
              maxLength={50}
              required
            />
            <p className="text-[11px] text-muted-foreground">3–50 chars · becomes the URL slug</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="branch" className="text-xs text-muted-foreground">Branch</Label>
            <BranchField key={branchesUrl} id="branch" value={branch} onChange={chooseBranch} branches={repoUrl.trim() === branchesUrl ? branches : []} />
          </div>
        </div>

        {showDescription ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="project-description" className="text-xs text-muted-foreground">Description</Label>
              <span className="text-[11px] text-muted-foreground">{description.length}/500</span>
            </div>
            <Textarea
              id="project-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Brief description of the project…"
              maxLength={500}
              rows={2}
              className="resize-none"
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setShowDescription(true)}
            className="flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            <Plus className="h-3 w-3" />
            Add description
          </button>
        )}
      </section>

      {/* ── Step 3: Framework ── */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <StepHeading n={3} label="Framework" />
          {detecting && (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />
              Detecting…
            </span>
          )}
        </div>

        <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-2">
          {PROJECT_TYPES.map((key) => {
            const { Logo, label } = FRAMEWORK_CONFIG[key];
            const isSelected = type === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setType(key);
                  setDetectedType(null);
                  // NEXTJS defaults OFF — only auto-ON if output:'export' was detected
                  setUseStaticHosting((LOCKED_STATIC_TYPES as readonly string[]).includes(key));
                }}
                className={cn(
                  'flex shrink-0 flex-col items-center gap-2 rounded-xl border-2 px-3.5 py-3 transition-all',
                  'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
                  isSelected
                    ? 'border-primary bg-primary/10'
                    : 'border-transparent bg-muted/50 hover:border-border hover:bg-muted'
                )}
                aria-pressed={isSelected}
              >
                <Logo size={28} />
                <span className={cn(
                  'whitespace-nowrap text-[11px] font-semibold',
                  isSelected ? 'text-primary' : 'text-foreground',
                )}>
                  {label}
                </span>
                {isSelected && detectedType === key && (
                  <span className="flex items-center gap-0.5 text-[9px] font-bold uppercase tracking-wider text-primary">
                    <Wand2 className="h-2.5 w-2.5" />
                    detected
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </section>

      {/* ── Step 4: Hosting (static-capable types only) ── */}
      {(STATIC_CAPABLE_TYPES as readonly string[]).includes(type) && (
        <section className="space-y-3">
          <StepHeading n={4} label="Hosting" />
          {type === 'NEXTJS' ? (
            <div className="flex items-center justify-between rounded-lg border p-4">
              <div className="space-y-0.5">
                <p id="create-static-export-title" className="text-sm font-medium">Static export</p>
                <p id="create-static-export-desc" className="text-xs text-muted-foreground">
                  Builds as static HTML/CSS/JS — no server, no RAM, instant load. Disable only if you need API routes or server-side rendering.
                </p>
              </div>
              <Switch
                checked={useStaticHosting}
                onCheckedChange={setUseStaticHosting}
                aria-labelledby="create-static-export-title"
                aria-describedby="create-static-export-desc"
              />
            </div>
          ) : (
            <div className="flex items-center justify-between rounded-lg border p-4 opacity-90">
              <div className="space-y-0.5">
                <p id="create-static-hosting-title" className="text-sm font-medium">Static hosting</p>
                <p id="create-static-hosting-desc" className="text-xs text-muted-foreground">
                  Optimized for this framework. Always enabled.
                </p>
              </div>
              <Switch
                checked
                disabled
                aria-labelledby="create-static-hosting-title"
                aria-describedby="create-static-hosting-desc"
              />
            </div>
          )}
        </section>
      )}

      <CreateAndDeployFooter pending={pending} error={error} label="Create project" />
    </form>
  );

  const formContent = view === 'wordpress' ? (
    <OneClickWordPressForm
      name={name}
      onNameChange={setName}
      onSuccess={onSuccess}
      onBack={() => {
        // Its button unmounted with the repository form: render that form now so focus can return to it.
        flushSync(() => setView('form'));
        wordpressButtonRef.current?.focus();
      }}
    />
  ) : repoContent;
  if (embedded) return <div className={cn(className)}>{formContent}</div>;

  return (
    <Card className={cn(className)}>
      <CardHeader className="pb-4">
        <CardTitle>Create project</CardTitle>
        <CardDescription>Deploy a repository, or start a WordPress site with just a name.</CardDescription>
      </CardHeader>
      <CardContent>{formContent}</CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// StepHeading
// ---------------------------------------------------------------------------

function StepHeading({ n, label }: { n: number; label: string }): React.ReactElement {
  return (
    <div className="flex items-center gap-2">
      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground">
        {n}
      </span>
      <span className="text-sm font-semibold">{label}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ProviderButton
// ---------------------------------------------------------------------------

function ProviderButton({
  label,
  icon,
  info,
  loading,
  connecting,
  onConnect,
  onPick,
}: {
  label: string;
  icon: React.ReactElement;
  info: ProviderInfo | null;
  loading: boolean;
  connecting: boolean;
  onConnect: () => void;
  onPick: () => void;
}): React.ReactElement {
  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        Checking…
      </div>
    );
  }

  if (info) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border border-green-500/25 bg-green-500/5 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-green-600 dark:text-green-400">{icon}</span>
          <div className="min-w-0">
            <div className="flex items-center gap-1">
              <span className="text-xs font-semibold">{label}</span>
              <CheckCircle2 className="h-3 w-3 shrink-0 text-green-500" />
            </div>
            <p className="truncate text-[11px] text-muted-foreground">@{info.username}</p>
          </div>
        </div>
        <Button type="button" variant="secondary" size="xs" onClick={onPick} className="shrink-0 px-2.5">
          Browse
          <ChevronDown className="ml-1 h-3 w-3" />
        </Button>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onConnect}
      disabled={connecting}
      className={cn(
        'flex w-full items-center gap-2.5 rounded-lg border-2 border-dashed px-3 py-2.5 text-left transition-colors',
        'hover:border-primary/40 hover:bg-muted/40 disabled:cursor-not-allowed disabled:opacity-50',
        'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
      )}
    >
      {connecting ? (
        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" />
      ) : (
        <span className="shrink-0 text-muted-foreground">{icon}</span>
      )}
      <div>
        <p className="text-xs font-semibold">{connecting ? 'Connecting…' : label}</p>
        <p className="text-[11px] text-muted-foreground">
          {connecting ? 'Complete in popup' : 'Connect account'}
        </p>
      </div>
    </button>
  );
}
