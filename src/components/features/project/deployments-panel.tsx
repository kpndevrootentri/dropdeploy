'use client';

import { useEffect, useRef, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { formatDateTime, formatDuration, formatRelative, NETWORK_ERROR } from '@/lib/utils';
import { compareUrl } from '@/lib/git-url';
import { DeploymentFailure } from '@/components/features/deployment-failure';
import { InlineConfirm } from '@/components/ui/inline-confirm';
import { ExternalLink, GitBranch, Loader2, Rocket } from 'lucide-react';
import { BuildProgress, ElapsedTimer, StatusBadge, StatusIcon } from './deployment-ui';
import { DeploymentLogs } from './deployment-logs';
import type { Deployment, ProjectDetail } from './types';

const DEPLOYMENTS_PAGE_SIZE = 5;

function DeploymentRow({
  deployment,
  projectId,
  branch,
  isDeployInProgress,
  onRetried,
  source,
  changesUrl,
}: {
  deployment: Deployment;
  projectId: string;
  branch: string;
  isDeployInProgress: boolean;
  onRetried: () => void;
  source?: string;
  /** Code changes since the previous successful deployment, when there is one. */
  changesUrl?: string | null;
}): React.ReactElement {
  const isUpload = source === 'UPLOAD';
  const isInProgress = deployment.status === 'QUEUED' || deployment.status === 'BUILDING';
  const isFinished = deployment.status === 'DEPLOYED' || deployment.status === 'FAILED';
  const isFailed = deployment.status === 'FAILED';
  const canCancel = deployment.status === 'QUEUED';
  const canRedeploy = deployment.status === 'DEPLOYED' || deployment.status === 'CANCELLED';
  const isLive = deployment.status === 'DEPLOYED' && deployment.subdomain !== null;
  // Uploads keep their file instead of an image; a pruned one is refused by the server.
  const canRollback = deployment.status === 'DEPLOYED' && !isLive && (!!deployment.imageTag || isUpload);

  const deploymentApi = `/api/projects/${projectId}/deployments/${deployment.id}`;
  const paths = {
    cancel: `${deploymentApi}/cancel`,
    retry: `${deploymentApi}/retry`,
    rollback: `${deploymentApi}/rollback`,
    redeploy: `/api/projects/${projectId}/deploy`,
  };
  /** Path of the action in flight; every action button is disabled while one runs. */
  const [pending, setPending] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const buildDuration =
    isFinished && deployment.startedAt && deployment.completedAt
      ? new Date(deployment.completedAt).getTime() - new Date(deployment.startedAt).getTime()
      : null;

  const run = async (path: string, fallback: string): Promise<void> => {
    setActionError(null);
    setPending(path);
    try {
      const res = await fetch(path, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionError(data?.error?.message ?? fallback);
      } else {
        onRetried();
      }
    } catch {
      setActionError(NETWORK_ERROR);
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="border rounded-lg overflow-hidden">
      {/* On a narrow row the buttons drop to their own line together, kept to the right */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
        {isInProgress ? (
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-yellow-500" />
        ) : (
          <StatusIcon status={deployment.status} />
        )}
        <div className="min-w-0 grow basis-40">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-sm font-medium truncate">
              {deployment.id.slice(0, 8)}
            </span>
            <StatusBadge status={deployment.status} />
            {isLive && (
              <span className="text-[10px] font-medium uppercase tracking-wide text-success">Live</span>
            )}
            {deployment.rollbackOfId && (
              <span className="text-xs text-muted-foreground" title={`Re-ran deployment ${deployment.rollbackOfId}`}>
                &middot; rollback of {deployment.rollbackOfId.slice(0, 8)}
              </span>
            )}
          </div>
          <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 mt-0.5">
            <p className="text-xs text-muted-foreground">
              {formatRelative(deployment.createdAt)} &middot; {formatDateTime(deployment.createdAt)}
            </p>
            {isInProgress && deployment.startedAt && (
              <span className="text-xs text-warning font-medium">
                <ElapsedTimer since={deployment.startedAt} />
              </span>
            )}
            {buildDuration !== null && (
              <span className="text-xs text-muted-foreground">
                &middot; {formatDuration(buildDuration)}
              </span>
            )}
            {!isUpload && (
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                &middot; <GitBranch className="h-3 w-3" />{branch}
              </span>
            )}
            {!isUpload && deployment.commitHash && (
              <span className="text-xs font-mono text-muted-foreground">
                &middot; {deployment.commitHash.slice(0, 7)}
              </span>
            )}
            {changesUrl && (
              <span className="text-xs text-muted-foreground">
                &middot;{' '}
                <a
                  href={changesUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
                  title="Code changes since the previous successful deployment"
                >
                  Compare <ExternalLink className="h-3 w-3" />
                </a>
              </span>
            )}
          </div>
          {isInProgress && deployment.status === 'BUILDING' && (
            <BuildProgress currentStep={deployment.buildStep} />
          )}
          {isFailed && (
            <DeploymentFailure buildStep={deployment.buildStep} failureReason={deployment.failureReason} className="mt-1" />
          )}
          {actionError && (
            <p className="text-xs text-destructive mt-1" role="alert">{actionError}</p>
          )}
        </div>
        {/* empty:hidden drops the wrapper (and its gap) when no button renders */}
        <div className="ml-auto flex shrink-0 gap-4 empty:hidden">
          {canCancel && (
            <Button
              variant="outline"
              size="xs"
              className="shrink-0 px-2 text-destructive border-destructive/40 hover:bg-destructive/10"
              onClick={() => { void run(paths.cancel, 'Cancel failed'); }}
              disabled={pending !== null}
            >
              {pending === paths.cancel ? (
                <><Loader2 className="h-3 w-3 animate-spin" /><span className="sr-only">Cancelling…</span></>
              ) : (
                'Cancel'
              )}
            </Button>
          )}
          {isFailed && (
            <Button
              variant="outline"
              size="xs"
              className="shrink-0 px-2"
              onClick={() => { void run(paths.retry, 'Retry failed'); }}
              disabled={pending !== null}
            >
              {pending === paths.retry ? (
                <><Loader2 className="h-3 w-3 animate-spin" /><span className="sr-only">Retrying…</span></>
              ) : (
                'Retry'
              )}
            </Button>
          )}
          {canRollback && (
            <InlineConfirm
              question="Roll back to this one?"
              confirmLabel="Yes, roll back"
              pendingLabel="Rolling back…"
              disabled={pending !== null || isDeployInProgress}
              // The row stays either way; its error, if any, shows above.
              onConfirm={async () => { await run(paths.rollback, 'Rollback failed'); return true; }}
            >
              <Button
                variant="outline"
                size="xs"
                className="shrink-0 px-2"
                disabled={pending !== null || isDeployInProgress}
                title={isDeployInProgress
                  ? 'A deployment is already in progress'
                  : isUpload
                    ? 'Publish this uploaded version again'
                    : 'Run this deployment again (same build, current environment variables)'}
              >
                Roll back
              </Button>
            </InlineConfirm>
          )}
          {canRedeploy && !isUpload && (
            <Button
              variant="outline"
              size="xs"
              className="shrink-0 px-2"
              onClick={() => { void run(paths.redeploy, 'Redeploy failed'); }}
              disabled={pending !== null || isDeployInProgress}
              title={isDeployInProgress ? 'A deployment is already in progress' : 'Redeploy from latest commit'}
            >
              {pending === paths.redeploy ? (
                <><Loader2 className="h-3 w-3 animate-spin" /><span className="sr-only">Redeploying…</span></>
              ) : (
                'Redeploy'
              )}
            </Button>
          )}
        </div>
      </div>
      <DeploymentLogs deployment={deployment} projectId={projectId} />
    </div>
  );
}

export function DeploymentsPanel({
  project,
  isInProgress,
  onRetried,
  onDeploy,
  deploying,
  deployMessage,
  deployError,
}: {
  project: ProjectDetail;
  isInProgress: boolean;
  onRetried: () => void;
  onDeploy: () => void;
  deploying: boolean;
  deployMessage: string | null;
  deployError: string | null;
}): React.ReactElement {
  const [extraDeployments, setExtraDeployments] = useState<Deployment[]>([]);
  const [deploymentTotal, setDeploymentTotal] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  // previousDeployedCommit of the last page loaded through "Load more".
  const [extraPreviousCommit, setExtraPreviousCommit] = useState<string | null>(null);

  const firstDeploymentId = project.deployments[0]?.id;
  const prevFirstDeploymentIdRef = useRef<string | undefined>(firstDeploymentId);
  useEffect(() => {
    if (prevFirstDeploymentIdRef.current !== firstDeploymentId) {
      prevFirstDeploymentIdRef.current = firstDeploymentId;
      setExtraDeployments([]);
      setDeploymentTotal(null);
    }
  }, [firstDeploymentId]);

  const allDeployments = [...project.deployments, ...extraDeployments];
  // The newest successful commit older than every loaded row, from the server.
  const olderDeployedCommit = extraDeployments.length > 0 ? extraPreviousCommit : project.previousDeployedCommit;
  const hasMoreDeployments =
    deploymentTotal !== null
      ? allDeployments.length < deploymentTotal
      : project.deployments.length >= DEPLOYMENTS_PAGE_SIZE;

  const loadMoreDeployments = async (): Promise<void> => {
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const res = await fetch(
        `/api/projects/${project.id}/deployments?skip=${allDeployments.length}&limit=${DEPLOYMENTS_PAGE_SIZE}`
      );
      const data = await res.json() as {
        success: boolean;
        data?: { deployments: Deployment[]; total: number; previousDeployedCommit?: string | null };
        error?: { message: string };
      };
      if (!res.ok) {
        setLoadMoreError(data?.error?.message ?? 'Failed to load more');
      } else if (data.data) {
        setExtraDeployments((prev) => [...prev, ...data.data!.deployments]);
        setDeploymentTotal(data.data.total);
        setExtraPreviousCommit(data.data.previousDeployedCommit ?? null);
      }
    } catch {
      setLoadMoreError('Failed to load more deployments');
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-4">
        <div className="flex items-center justify-between">
          <CardTitle as="h2" className="text-base">Deployments</CardTitle>
          <div className="flex items-center gap-3">
            <span className="text-xs text-muted-foreground">
              {deploymentTotal !== null
                ? `${allDeployments.length} of ${deploymentTotal}`
                : allDeployments.length}{' '}
              deployment{(deploymentTotal ?? allDeployments.length) !== 1 ? 's' : ''}
            </span>
            {project.source !== 'UPLOAD' && (
              <div className="flex flex-col items-end gap-1">
                <Button
                  size="sm"
                  onClick={onDeploy}
                  disabled={deploying || !!project.stoppedAt}
                  title={isInProgress ? 'A build is running — clicking will queue a new deployment' : undefined}
                >
                  {deploying ? (
                    <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Rocket className="mr-2 h-3.5 w-3.5" />
                  )}
                  {deploying ? 'Deploying…' : allDeployments.length === 0 ? 'Deploy' : 'Redeploy'}
                </Button>
                {project.stoppedAt && (
                  <p className="max-w-xs text-right text-xs text-muted-foreground">An admin stopped this site. Ask an admin to restart it.</p>
                )}
                {deployError && (
                  <p className="max-w-xs text-right text-xs text-destructive" role="alert">{deployError}</p>
                )}
                {deployMessage && (
                  <p className="text-xs text-muted-foreground" aria-hidden="true">{deployMessage}</p>
                )}
                {/* Always mounted, so screen readers hear the message when it fills in; the visible copy is hidden from them so it is read once. */}
                <p role="status" className="sr-only">{deployMessage}</p>
              </div>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {allDeployments.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 text-center">
            <Rocket className="h-8 w-8 text-muted-foreground/40 mb-2" />
            <p className="text-sm text-muted-foreground">No deployments yet</p>
            <p className="text-xs text-muted-foreground mt-1">
              Click &quot;Deploy&quot; to create your first deployment.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {allDeployments.map((deployment, i) => (
              <DeploymentRow
                key={deployment.id}
                deployment={deployment}
                projectId={project.id}
                branch={project.branch}
                isDeployInProgress={isInProgress}
                onRetried={onRetried}
                source={project.source}
                // A rollback goes back to an older commit, so a compare against the live one would be empty.
                changesUrl={deployment.rollbackOfId ? null : compareUrl({
                  source: project.source,
                  repoUrl: project.githubUrl,
                  fromSha: allDeployments.slice(i + 1).find((d) => d.status === 'DEPLOYED' && d.commitHash)?.commitHash
                    ?? olderDeployedCommit,
                  toSha: deployment.commitHash,
                })}
              />
            ))}
            {hasMoreDeployments && (
              <div className="pt-1">
                {loadMoreError && (
                  <p className="text-xs text-destructive mb-1" role="alert">{loadMoreError}</p>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full text-xs text-muted-foreground"
                  onClick={() => { void loadMoreDeployments(); }}
                  disabled={loadingMore}
                >
                  {loadingMore ? (
                    <><Loader2 className="mr-2 h-3 w-3 animate-spin" />Loading…</>
                  ) : (
                    'Load more'
                  )}
                </Button>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
