'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input, CODE_FIELD_PROPS } from '@/components/ui/input';
import { BranchField, useRepoBranches } from '@/components/features/branch-field';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { FRAMEWORK_CONFIG, frameworkOf } from '@/components/ui/framework-logo';
import { CopyValue } from '@/components/ui/copy-value';
import { NotificationsPanel } from '@/components/features/notifications-panel';
import { AccessListPanel } from '@/components/features/access-list-panel';
import { AddToBatchCard } from '@/components/features/add-to-batch-card';
import { AnalyticsSettingsCard } from './analytics-settings-card';
import { cn, matchesConfirmWord } from '@/lib/utils';
import { apiRequest, failureMessage } from '@/lib/api-request';
import { isGitSource } from '@/lib/git-url';
import type { GitLabWebhookSetup } from '@/services/webhook';
import { PROJECT_TYPES } from '@/types/project.types';
import { Check, GitBranch, Loader2, Lock, Trash2, Zap } from 'lucide-react';
import type { FrameworkType, ProjectDetail } from './types';

const LOCKED_STATIC_TYPES = ['STATIC', 'REACT', 'VUE', 'SVELTE'] as const;
const STATIC_ELIGIBLE_TYPES = [...LOCKED_STATIC_TYPES, 'NEXTJS'] as const;

export function SettingsPanel({
  project,
  onUpdated,
}: {
  project: ProjectDetail;
  onUpdated: () => void;
}): React.ReactElement {
  const router = useRouter();
  const framework = frameworkOf(project.type);
  // No repo to pick a branch from, and it can only run WordPress.
  const isOneClick = project.source === 'TEMPLATE';

  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description ?? '');
  const [type, setType] = useState<FrameworkType>(framework);
  const [branch, setBranch] = useState(project.branch ?? 'main');
  const [saving, setSaving] = useState(false);

  const { branches, load: loadBranches } = useRepoBranches();
  const repoUrl = isOneClick || !isGitSource(project.source) ? '' : project.githubUrl ?? '';
  useEffect(() => {
    void loadBranches(repoUrl);
  }, [loadBranches, repoUrl]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState(false);

  const [isPrivate, setIsPrivate] = useState(project.isPrivate);
  const [privacySaving, setPrivacySaving] = useState(false);
  const [privacyError, setPrivacyError] = useState<string | null>(null);

  const [autoDeploy, setAutoDeploy] = useState(project.autoDeploy);
  const [autoDeploySaving, setAutoDeploySaving] = useState(false);
  const [autoDeployError, setAutoDeployError] = useState<string | null>(null);
  // GitLab only: the webhook URL and secret from turning auto-deploy on (shown once), and whether it was just turned off.
  const [gitlabWebhook, setGitlabWebhook] = useState<GitLabWebhookSetup | null>(null);
  const [gitlabTurnedOff, setGitlabTurnedOff] = useState(false);

  const [useStaticHosting, setUseStaticHosting] = useState(project.useStaticHosting);

  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Re-sync the General form when its server values change (e.g. after save + refetch).
  const generalKey = JSON.stringify([project.id, project.name, project.description, project.branch, framework]);
  const [syncedGeneral, setSyncedGeneral] = useState(generalKey);
  if (syncedGeneral !== generalKey) {
    setSyncedGeneral(generalKey);
    setName(project.name);
    setDescription(project.description ?? '');
    setType(framework);
    setBranch(project.branch ?? 'main');
  }

  // The toggles re-sync on their own, so a toggle's refetch leaves unsaved General edits alone.
  const [syncedToggles, setSyncedToggles] = useState({ isPrivate: project.isPrivate, autoDeploy: project.autoDeploy });
  if (syncedToggles.isPrivate !== project.isPrivate || syncedToggles.autoDeploy !== project.autoDeploy) {
    setSyncedToggles({ isPrivate: project.isPrivate, autoDeploy: project.autoDeploy });
    setIsPrivate(project.isPrivate);
    setAutoDeploy(project.autoDeploy);
  }

  const isStaticEligible = (STATIC_ELIGIBLE_TYPES as readonly string[]).includes(type);
  const isLockedStatic = (LOCKED_STATIC_TYPES as readonly string[]).includes(type);
  const hasChanges =
    name !== project.name ||
    description !== (project.description ?? '') ||
    type !== framework ||
    branch !== (project.branch ?? 'main') ||
    (type === 'NEXTJS' && useStaticHosting !== project.useStaticHosting);

  /** PATCHes the project and refreshes it; resolves to the reply, or to null once `setError` holds the message. */
  const patchProject = async ({ body, setBusy, setError, fallback }: {
    body: Record<string, unknown>;
    setBusy: (busy: boolean) => void;
    setError: (message: string | null) => void;
    fallback: string;
  }): Promise<{ data?: { gitlabWebhook?: GitLabWebhookSetup | null } } | null> => {
    setError(null);
    setBusy(true);
    try {
      const data = await apiRequest<{ gitlabWebhook?: GitLabWebhookSetup | null }>(`/api/projects/${project.id}`, { method: 'PATCH', body, fallback });
      onUpdated();
      return { data };
    } catch (err) {
      setError(failureMessage(err));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setSaveError(null);
    setSaveSuccess(false);

    if (name.trim().length < 3) {
      setSaveError('Project name must be at least 3 characters');
      return;
    }

    const saved = await patchProject({
      body: {
        name: name.trim(),
        description: description.trim() || null,
        type,
        branch: branch.trim() || 'main',
        useStaticHosting: isStaticEligible ? useStaticHosting : undefined,
      },
      setBusy: setSaving,
      setError: setSaveError,
      fallback: 'Failed to save',
    });
    if (saved) {
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 2000);
    }
  };

  const handlePrivacyToggle = async (next: boolean): Promise<void> => {
    setIsPrivate(next);
    const saved = await patchProject({ body: { isPrivate: next }, setBusy: setPrivacySaving, setError: setPrivacyError, fallback: 'Failed to update' });
    if (!saved) setIsPrivate(!next); // revert on failure
  };

  // Also rotates a GitLab secret: called with true while auto-deploy is already on.
  const handleAutoDeployToggle = async (next: boolean): Promise<void> => {
    const previous = autoDeploy;
    setAutoDeploy(next);
    const saved = await patchProject({ body: { autoDeploy: next }, setBusy: setAutoDeploySaving, setError: setAutoDeployError, fallback: 'Failed to update' });
    if (!saved) {
      setAutoDeploy(previous); // revert on failure
      return;
    }
    setGitlabWebhook(saved.data?.gitlabWebhook ?? null);
    setGitlabTurnedOff(!next);
  };

  const handleDelete = async (): Promise<void> => {
    setDeleteError(null);
    setDeleting(true);
    try {
      await apiRequest(`/api/projects/${project.id}`, { method: 'DELETE', fallback: 'Failed to delete' });
      router.push('/dashboard');
    } catch (err) {
      setDeleteError(failureMessage(err));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* General Settings */}
      <Card>
        <CardHeader>
          <CardTitle as="h2" className="text-base">General</CardTitle>
          <CardDescription>Update your project name, description, and framework.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSave} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="settings-name">Project name</Label>
              <Input
                id="settings-name"
                {...CODE_FIELD_PROPS}
                value={name}
                onChange={(e) => setName(e.target.value)}
                minLength={3}
                maxLength={50}
                required
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="settings-description">Description</Label>
              <Textarea
                id="settings-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={500}
                rows={3}
                placeholder="Brief description of the project"
              />
              <p className="text-xs text-muted-foreground">{description.length}/500</p>
            </div>

            {!isOneClick && (
              <>
                <div className="space-y-2">
                  <Label htmlFor="settings-branch">Branch</Label>
                  <div className="flex items-center gap-2">
                    <GitBranch className="h-4 w-4 text-muted-foreground shrink-0" />
                    <BranchField id="settings-branch" value={branch} onChange={setBranch} branches={branches} />
                  </div>
                  <p className="text-xs text-muted-foreground">The git branch to deploy. Changing this and redeploying will switch to the new branch.</p>
                </div>

                <div className="space-y-2">
                  <Label>Framework</Label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3" role="group" aria-label="Framework">
                    {PROJECT_TYPES.map((key) => {
                      const config = FRAMEWORK_CONFIG[key];
                      const { Logo, label, description: desc } = config;
                      const isSelected = type === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => {
                            setType(key);
                            if ((LOCKED_STATIC_TYPES as readonly string[]).includes(key)) {
                              setUseStaticHosting(true);
                            }
                          }}
                          className={cn(
                            'flex flex-col items-center gap-1.5 rounded-lg border-2 px-3 py-3 text-center transition-colors',
                            'hover:bg-muted/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
                            isSelected
                              ? 'border-primary bg-primary/10'
                              : 'border-input bg-card'
                          )}
                          aria-pressed={isSelected}
                          aria-label={`${label} – ${desc}`}
                        >
                          <Logo size={32} className="shrink-0" />
                          <span className="text-xs font-medium">{label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            {isStaticEligible && (
              type === 'NEXTJS' ? (
                <div className="flex items-center justify-between rounded-lg border p-4">
                  <div className="space-y-0.5">
                    <p id="settings-static-export-title" className="text-sm font-medium">Static export</p>
                    <p id="settings-static-export-desc" className="text-xs text-muted-foreground">
                      Builds as static HTML/CSS/JS — no server, no RAM, instant load. Disable only if you need API routes or server-side rendering.
                    </p>
                  </div>
                  <Switch
                    checked={useStaticHosting}
                    onCheckedChange={setUseStaticHosting}
                    aria-labelledby="settings-static-export-title"
                    aria-describedby="settings-static-export-desc"
                  />
                </div>
              ) : isLockedStatic && (
                <div className="flex items-center justify-between rounded-lg border p-4 opacity-90">
                  <div className="space-y-0.5">
                    <p id="settings-static-hosting-title" className="text-sm font-medium">Static hosting</p>
                    <p id="settings-static-hosting-desc" className="text-xs text-muted-foreground">
                      Optimized for this framework. Always enabled.
                    </p>
                  </div>
                  <Switch
                    checked
                    disabled
                    aria-labelledby="settings-static-hosting-title"
                    aria-describedby="settings-static-hosting-desc"
                  />
                </div>
              )
            )}

            {saveError && (
              <p className="text-sm text-destructive" role="alert">{saveError}</p>
            )}

            <div className="flex items-center gap-3">
              <Button type="submit" disabled={saving || !hasChanges}>
                {saving ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Saving…
                  </>
                ) : saveSuccess ? (
                  <>
                    <Check className="mr-2 h-4 w-4" />
                    Saved
                  </>
                ) : (
                  'Save changes'
                )}
              </Button>
              {!hasChanges && (
                <span className="text-xs text-muted-foreground">No changes</span>
              )}
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Auto-deploy on git push — GitHub and GitLab projects */}
      {isGitSource(project.source) && (
        <Card>
          <CardHeader>
            <CardTitle as="h2" className="text-base">Auto-Deploy</CardTitle>
            <CardDescription>
              When enabled, every push to the <span className="font-medium">{project.branch}</span> branch
              automatically triggers a new deployment.{' '}
              {project.source === 'GITHUB'
                ? 'Entrify registers a webhook on your GitHub repository.'
                : 'You add a webhook to your GitLab project once, with the URL and secret Entrify shows you.'}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <Zap className="h-4 w-4 text-muted-foreground" />
                <div>
                  <p id="auto-deploy-title" className="text-sm font-medium">Deploy on push</p>
                  <p id="auto-deploy-desc" className="text-xs text-muted-foreground">
                    {autoDeploy
                      ? `Pushes to ${project.branch} will deploy automatically`
                      : 'Deployments are triggered manually'}
                  </p>
                </div>
              </div>
              <Switch
                checked={autoDeploy}
                disabled={autoDeploySaving}
                onCheckedChange={(on) => { void handleAutoDeployToggle(on); }}
                aria-labelledby="auto-deploy-title"
                aria-describedby="auto-deploy-desc"
              />
            </div>
            {project.source === 'GITLAB' && autoDeploy && (gitlabWebhook ? (
              <div role="status" className="mt-4 space-y-3 rounded-lg border border-green-500/30 bg-green-500/10 p-3 text-sm">
                <p>
                  In GitLab, open your project&apos;s <span className="font-medium">Settings → Webhooks</span>, click{' '}
                  <span className="font-medium">Add new webhook</span> and fill in:
                </p>
                <CopyValue label="URL" value={gitlabWebhook.url} />
                <CopyValue label="Secret token" hint="Copy it now. It will not be shown again." value={gitlabWebhook.secret} emphasis />
                <p>
                  Trigger: <span className="font-medium">Push events</span>, all branches. Entrify deploys only pushes
                  to {project.branch}.
                </p>
              </div>
            ) : project.autoDeploy && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">
                  Secret hidden. A new one replaces it: the GitLab webhook stops working until you paste it there.
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={autoDeploySaving}
                  onClick={() => { void handleAutoDeployToggle(true); }}
                >
                  Generate new secret
                </Button>
              </div>
            ))}
            {project.source === 'GITLAB' && !autoDeploy && gitlabTurnedOff && (
              <p className="text-xs text-muted-foreground mt-3">
                Also delete the webhook in GitLab (Settings → Webhooks). Entrify now ignores its pushes.
              </p>
            )}
            {autoDeployError && (
              <p className="text-sm text-destructive mt-3" role="alert">{autoDeployError}</p>
            )}
          </CardContent>
        </Card>
      )}

      <NotificationsPanel projectId={project.id} />

      {/* Privacy */}
      <Card>
        <CardHeader>
          <CardTitle as="h2" className="text-base">URL Privacy</CardTitle>
          <CardDescription>
            When enabled, only the owner and people you grant access to can open the deployed URL.
            Manage who has access below. Public URLs remain accessible to everyone.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-muted-foreground" />
              <div>
                <p id="private-url-title" className="text-sm font-medium">Private URL</p>
                <p id="private-url-desc" className="text-xs text-muted-foreground">
                  {isPrivate ? 'Only the owner and granted users can access this URL' : 'Anyone with the link can access this URL'}
                </p>
              </div>
            </div>
            <Switch
              checked={isPrivate}
              disabled={privacySaving}
              onCheckedChange={(on) => { void handlePrivacyToggle(on); }}
              aria-labelledby="private-url-title"
              aria-describedby="private-url-desc"
            />
          </div>
          <p className="text-xs text-muted-foreground mt-3">
            Batch mentors and admins can also open it, and every viewer must sign in to Entrify first.
          </p>
          {privacyError && (
            <p className="text-sm text-destructive mt-3" role="alert">{privacyError}</p>
          )}
        </CardContent>
      </Card>

      {/* Access list — only relevant while the URL is private */}
      {isPrivate && <AccessListPanel projectId={project.id} />}

      <AnalyticsSettingsCard projectId={project.id} mode={project.analytics} onUpdated={onUpdated} />

      <AddToBatchCard projectId={project.id} cohortId={project.cohortId} onAdded={onUpdated} />

      {/* Danger Zone */}
      <Card className="border-destructive/50">
        <CardHeader>
          <CardTitle as="h2" className="text-base text-destructive">Danger Zone</CardTitle>
          <CardDescription>
            Permanently delete this project and all its deployments. This action cannot be undone.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="delete-confirm">
              Type <span className="font-mono font-semibold">{project.name}</span> to confirm
            </Label>
            <Input
              id="delete-confirm"
              {...CODE_FIELD_PROPS}
              value={deleteConfirm}
              onChange={(e) => setDeleteConfirm(e.target.value)}
              placeholder={project.name}
            />
          </div>

          {deleteError && (
            <p className="text-sm text-destructive" role="alert">{deleteError}</p>
          )}

          <Button
            variant="destructive"
            disabled={!matchesConfirmWord(deleteConfirm, project.name) || deleting}
            onClick={handleDelete}
          >
            {deleting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Deleting…
              </>
            ) : (
              <>
                <Trash2 className="mr-2 h-4 w-4" />
                Delete project
              </>
            )}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
