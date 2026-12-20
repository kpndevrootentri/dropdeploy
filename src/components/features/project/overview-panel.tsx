'use client';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { FrameworkLogo, frameworkOf, getProjectUrl } from '@/components/ui/framework-logo';
import { useCopyFeedback } from '@/components/ui/copy-value';
import { ReuploadCard } from '@/components/features/reupload-card';
import { previousVersionNotice } from '@/components/features/deployment-failure';
import { cn, formatDate, formatRelative } from '@/lib/utils';
import { GIT_SOURCE_LABELS, isGitSource } from '@/lib/git-url';
import { Check, Copy, ExternalLink, GitBranch, Github, Globe, Lock } from 'lucide-react';
import { StatusBadge } from './deployment-ui';
import type { ProjectDetail } from './types';

const SOURCE_LABELS: Record<string, string> = { ...GIT_SOURCE_LABELS, UPLOAD: 'File upload', TEMPLATE: 'One-click WordPress' };

function PrivateBadge(): React.ReactElement {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-warning">
      <Lock className="h-3 w-3" />
      Private
    </span>
  );
}

export function OverviewPanel({
  project,
  deployError,
  isInProgress,
  onRetried,
}: {
  project: ProjectDetail;
  deployError: string | null;
  isInProgress: boolean;
  onRetried: () => void;
}): React.ReactElement {
  const framework = frameworkOf(project.type);

  const latestDeployment = project.deployments[0];
  const livePort = project.liveDeployment?.containerPort;
  const isDeployed = !!project.liveDeployment;
  const notice = previousVersionNotice(latestDeployment, project.liveDeployment, project.stoppedAt);
  const deployUrl = getProjectUrl(project.slug, livePort ?? undefined);
  const { copied: copiedUrl, copy: copyUrl } = useCopyFeedback(deployUrl);

  return (
    <div className="space-y-6">
      {deployError && (
        <p className="text-sm text-destructive" role="alert">{deployError}</p>
      )}

      {!project.stoppedAt && project.unhealthySince && (
        <p className="text-sm text-destructive" role="alert">
          Stopped responding {formatRelative(project.unhealthySince)}: {project.healthReason} Redeploy to start a fresh
          container, or open Advanced → Terminal.
        </p>
      )}

      {notice && (
        <p className={cn('text-sm', latestDeployment?.status === 'FAILED' ? 'text-destructive' : 'text-muted-foreground')}>
          {notice}
        </p>
      )}

      {/* Live URL banner */}
      {isDeployed && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-muted/50 px-4 py-3">
            <Globe className="h-4 w-4 shrink-0 text-green-500" />
            <span className="text-sm font-medium truncate grow basis-48" title={deployUrl}>
              {deployUrl}
            </span>
            {project.isPrivate && <PrivateBadge />}
            <StatusBadge status={project.stoppedAt ? 'STOPPED' : project.unhealthySince ? 'DOWN' : 'DEPLOYED'} />
            <div className="ml-auto flex shrink-0 gap-4">
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={copyUrl}
                title="Copy URL"
                aria-label="Copy URL"
              >
                {copiedUrl ? (
                  <Check className="h-3.5 w-3.5 text-green-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </Button>
              <Button variant="ghost" size="icon-xs" asChild>
                <a href={deployUrl} target="_blank" rel="noopener noreferrer" title="Open site" aria-label="Open site">
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Project details */}
      <Card>
        <CardHeader className="pb-4">
          <CardTitle as="h2" className="text-base">Project Details</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
            {project.description && (
              <div className="sm:col-span-2 lg:col-span-3">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-1">Description</p>
                <p className="text-sm">{project.description}</p>
              </div>
            )}
            <div>
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-1">Framework</p>
              <FrameworkLogo framework={framework} size={20} showLabel />
            </div>
            <div>
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-1">Source</p>
              <span className="text-sm">{SOURCE_LABELS[project.source] ?? project.source}</span>
            </div>
            {isGitSource(project.source) && (
              <div>
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-1">Branch</p>
                <span className="inline-flex items-center gap-1.5 text-sm font-mono">
                  <GitBranch className="h-3.5 w-3.5 text-muted-foreground" />
                  {project.branch}
                </span>
              </div>
            )}
            <div>
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-1">Status</p>
              <span className="text-sm">{project.stoppedAt ? 'Stopped' : isInProgress ? 'Deploying' : isDeployed ? 'Deployed' : 'Inactive'}</span>
            </div>
            {project.githubUrl && (
              <div className="sm:col-span-2 lg:col-span-3">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-1">Repository</p>
                <a
                  href={project.githubUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline"
                >
                  <Github className="h-3.5 w-3.5" />
                  {project.githubUrl.replace(/^https?:\/\/(www\.)?github\.com\//, '')}
                </a>
              </div>
            )}
            <div>
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-1">Slug</p>
              <p className="text-sm font-mono">{project.slug}</p>
            </div>
            <div>
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-1">Last Updated</p>
              <p className="text-sm">{formatDate(project.updatedAt)}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Re-upload section for UPLOAD projects */}
      {project.source === 'UPLOAD' && (
        <ReuploadCard projectId={project.id} onSuccess={onRetried} disabled={isInProgress} />
      )}

    </div>
  );
}
