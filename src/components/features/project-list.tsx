'use client';

import { useEffect, useState, useRef, useCallback } from 'react';
import { Card, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { ProjectTile, type ProjectItem } from '@/components/features/project-tile';
import { Button } from '@/components/ui/button';
import { copyToClipboard } from '@/components/ui/copy-value';
import { fetchOrLogin } from '@/lib/fetch-or-login';
import { cn } from '@/lib/utils';

const POLL_INTERVAL_MS = 2500;
const LOAD_ERROR = 'Could not load your projects.';

export type { ProjectItem };

export interface ProjectQuota {
  used: number;
  limit: number;
  available: number;
}

export function ProjectList({
  onRefresh,
  onQuota,
  onLive,
  onProjects,
  className,
}: {
  onRefresh?: number;
  onQuota?: (quota: ProjectQuota) => void;
  /** Called after every load with whether any project is serving. */
  onLive?: (hasLive: boolean) => void;
  /** Called after every load with the loaded projects. */
  onProjects?: (projects: ProjectItem[]) => void;
  className?: string;
}): React.ReactElement {
  // null until the first successful load; a failed load never replaces a list already shown.
  const [projects, setProjects] = useState<ProjectItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Bumped on every failed load so the alert remounts and is announced again, even with the same message.
  const [failures, setFailures] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const onQuotaRef = useRef(onQuota);
  onQuotaRef.current = onQuota;
  const onLiveRef = useRef(onLive);
  onLiveRef.current = onLive;
  const onProjectsRef = useRef(onProjects);
  onProjectsRef.current = onProjects;

  const applyResponse = useCallback((data: { success: boolean; data: ProjectItem[]; quota?: ProjectQuota }): boolean => {
    if (!data?.success || !Array.isArray(data.data)) return false;
    setProjects(data.data);
    setError(null);
    if (data.quota) onQuotaRef.current?.(data.quota);
    onLiveRef.current?.(data.data.some((p) => !!p.liveDeployment));
    onProjectsRef.current?.(data.data);
    return true;
  }, []);

  const fetchProjects = useCallback((isCurrent: () => boolean = () => true): Promise<void> => {
    const fail = (message: string): void => {
      setError(message);
      setFailures((n) => n + 1);
    };
    return fetchOrLogin('/api/projects')
      .then((res) => res.json())
      .then((data) => {
        if (isCurrent() && !applyResponse(data)) fail(data?.error?.message ?? LOAD_ERROR);
      })
      .catch(() => {
        if (isCurrent()) fail(LOAD_ERROR);
      });
  }, [applyResponse]);

  const hasInProgressDeployment = useCallback((list: ProjectItem[]): boolean => {
    return list.some((p) => {
      const status = p.deployments?.[0]?.status;
      return status === 'QUEUED' || status === 'BUILDING';
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchProjects(() => !cancelled);
    return () => {
      cancelled = true;
    };
  }, [onRefresh, fetchProjects]);

  useEffect(() => {
    if (!hasInProgressDeployment(projects ?? [])) {
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
      return;
    }
    if (pollRef.current) return;
    // Hidden tabs skip the tick and catch up once when shown again. A failed tick keeps the list as it is.
    const poll = (): void => {
      if (document.hidden) return;
      fetchOrLogin('/api/projects')
        .then((res) => res.json())
        .then(applyResponse)
        .catch(() => {});
    };
    pollRef.current = setInterval(poll, POLL_INTERVAL_MS);
    document.addEventListener('visibilitychange', poll);
    return () => {
      document.removeEventListener('visibilitychange', poll);
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [projects, hasInProgressDeployment, fetchProjects, applyResponse]);

  const handleCopyUrl = (url: string): void => {
    void copyToClipboard(url).then((copied) => {
      if (!copied) return;
      setCopiedUrl(url);
      setTimeout(() => setCopiedUrl(null), 2000);
    });
  };

  const errorNotice = error && (
    <div className="flex flex-wrap items-center gap-2">
      <p key={failures} role="alert" className="text-sm text-destructive">{error}</p>
      {/* The notice stays up while retrying so keyboard focus stays on this button; aria-disabled, not disabled, keeps it focusable. */}
      <Button
        variant="outline"
        size="sm"
        aria-disabled={retrying}
        onClick={() => {
          if (retrying) return;
          setRetrying(true);
          void fetchProjects().finally(() => setRetrying(false));
        }}
      >
        {retrying ? 'Retrying…' : 'Retry'}
      </Button>
    </div>
  );

  if (projects === null || projects.length === 0) {
    return (
      <Card className={cn(className)}>
        <CardHeader>
          <CardTitle as="h2">Your projects</CardTitle>
          {errorNotice || (
            <CardDescription>
              {projects ? 'No projects yet. Create one above to get started.' : 'Loading…'}
            </CardDescription>
          )}
        </CardHeader>
      </Card>
    );
  }

  return (
    <div className={cn('space-y-4', className)}>
      <div>
        <h2 className="text-lg font-semibold">Your projects</h2>
        <p className="text-sm text-muted-foreground">
          {projects.length} project{projects.length === 1 ? '' : 's'}
        </p>
      </div>
      {errorNotice}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {projects.map((project) => (
          <ProjectTile
            key={project.id}
            project={project}
            onCopyUrl={handleCopyUrl}
            copiedUrl={copiedUrl}
            onDeploySuccess={fetchProjects}
          />
        ))}
      </div>
    </div>
  );
}
