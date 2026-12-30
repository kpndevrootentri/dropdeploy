'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { Card, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { FrameworkLogo, frameworkOf, getProjectUrl } from '@/components/ui/framework-logo';
import { useFetchMutation } from '@/hooks/use-fetch-mutation';
import { fetchOrLogin } from '@/lib/fetch-or-login';
import { toast } from 'sonner';
import { cn, formatDate } from '@/lib/utils';
import { chunkErrorFallback } from '@/lib/chunk-error';
import { TITLE_SUFFIX } from '@/lib/json-ld';
import { OverviewPanel } from '@/components/features/project/overview-panel';
import { DeploymentsPanel } from '@/components/features/project/deployments-panel';
import { BUILD_POLL_MS, type ProjectDetail, type Tab } from '@/components/features/project/types';
import {
  ArrowLeft,
  Globe,
  Rocket,
  Loader2,
  LayoutDashboard,
  Settings,
  Terminal,
  KeyRound,
  BarChart2,
  BookOpen,
} from 'lucide-react';

// The other tabs load on first open; Overview and Deployments, the most used, ship with the page.
const panelLoading = (): React.ReactElement => (
  <div className="flex justify-center py-20">
    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
  </div>
);
const AnalyticsPanel = dynamic(
  () => import('@/components/features/project/analytics-panel').then((m) => m.AnalyticsPanel).catch(chunkErrorFallback),
  { loading: panelLoading },
);
const EnvVarsPanel = dynamic(
  () => import('@/components/features/env-vars-panel').then((m) => m.EnvVarsPanel).catch(chunkErrorFallback),
  { loading: panelLoading },
);
const DomainsPanel = dynamic(
  () => import('@/components/features/domains-panel').then((m) => m.DomainsPanel).catch(chunkErrorFallback),
  { loading: panelLoading },
);
const PublishPanel = dynamic(
  () => import('@/components/features/publish-panel').then((m) => m.PublishPanel).catch(chunkErrorFallback),
  { loading: panelLoading },
);
const SettingsPanel = dynamic(
  () => import('@/components/features/project/settings-panel').then((m) => m.SettingsPanel).catch(chunkErrorFallback),
  { loading: panelLoading },
);
// Carries the terminal with it, so the terminal code also loads only when Advanced is opened.
const AdvancedPanel = dynamic(
  () => import('@/components/features/project/advanced-panel').then((m) => m.AdvancedPanel).catch(chunkErrorFallback),
  { loading: panelLoading },
);

// ---------------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------------

const TABS: { key: Tab; label: string; icon: React.ReactNode }[] = [
  { key: 'overview', label: 'Overview', icon: <LayoutDashboard className="h-4 w-4" /> },
  { key: 'deployments', label: 'Deployments', icon: <Rocket className="h-4 w-4" /> },
  { key: 'analytics', label: 'Analytics', icon: <BarChart2 className="h-4 w-4" /> },
  { key: 'env', label: 'Environment', icon: <KeyRound className="h-4 w-4" /> },
  { key: 'domains', label: 'Domains', icon: <Globe className="h-4 w-4" /> },
  { key: 'publish', label: 'Publish', icon: <BookOpen className="h-4 w-4" /> },
  { key: 'settings', label: 'Settings', icon: <Settings className="h-4 w-4" /> },
  { key: 'advanced', label: 'Advanced', icon: <Terminal className="h-4 w-4" /> },
];

function Sidebar({ active, onSelect }: { active: Tab; onSelect: (t: Tab) => void }): React.ReactElement {
  return (
    <nav aria-label="Project sections" className="flex flex-row flex-nowrap overflow-x-auto gap-1 lg:flex-col lg:overflow-visible lg:gap-0.5 lg:w-48 lg:shrink-0">
      {TABS.map(({ key, label, icon }) => (
        <button
          key={key}
          type="button"
          onClick={() => onSelect(key)}
          aria-current={active === key ? 'page' : undefined}
          className={cn(
            'flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium transition-colors text-left',
            'hover:bg-muted',
            active === key
              ? 'bg-muted text-foreground'
              : 'text-muted-foreground'
          )}
        >
          {icon}
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}

// ---------------------------------------------------------------------------
// Main Page
// ---------------------------------------------------------------------------

export default function ProjectDetailPage(): React.ReactElement {
  const params = useParams<{ id: string }>();
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const tabParam = useSearchParams().get('tab');
  // ?tab= lets other pages link straight to a panel, e.g. the dashboard tile to a failed build's log.
  const [activeTab, setActiveTab] = useState<Tab>(TABS.find((t) => t.key === tabParam)?.key ?? 'overview');
  // Panels stay mounted (hidden) once opened, so typed input survives a switch.
  const [visited, setVisited] = useState<ReadonlySet<Tab>>(() => new Set([activeTab]));
  // Written back without a history entry, so a refresh or a copied link opens the same panel.
  const selectTab = useCallback((tab: Tab) => {
    setActiveTab(tab);
    setVisited((prev) => (prev.has(tab) ? prev : new Set(prev).add(tab)));
    const url = new URL(window.location.href);
    if (tab === 'overview') url.searchParams.delete('tab');
    else url.searchParams.set('tab', tab);
    window.history.replaceState(null, '', url.href);
  }, []);
  const panel = (tab: Tab, node: React.ReactNode): React.ReactNode =>
    visited.has(tab) && <div hidden={activeTab !== tab}>{node}</div>;
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const toastedDeploymentsRef = useRef<Set<string>>(new Set());

  const { execute: executeDeploy, loading: deploying, error: deployError, reset: resetDeploy } = useFetchMutation();
  const [deployMessage, setDeployMessage] = useState<string | null>(null);

  const fetchProject = useCallback(() => {
    fetchOrLogin(`/api/projects/${params.id}`)
      .then((res) => res.json())
      .then((data) => {
        if (data?.success && data.data) {
          setProject(data.data);
          setError(null);
        } else {
          setError(data?.error?.message ?? 'Project not found');
        }
      })
      .catch(() => setError('Failed to load project'))
      .finally(() => setLoading(false));
  }, [params.id]);

  useEffect(() => {
    fetchProject();
  }, [fetchProject]);

  // Derived during render (undefined until loaded), so the poll below is not rebuilt on every new `deployments` array.
  const hasInProgress = project?.deployments.some((d) => d.status === 'QUEUED' || d.status === 'BUILDING');

  // Always poll — fast (2.5s) when a build is running, slow (15s) when idle.
  // This ensures externally triggered deployments (e.g. from the CLI) appear without a manual refresh.
  // Hidden tabs skip the tick and catch up once when shown again.
  useEffect(() => {
    if (hasInProgress === undefined) return;

    const intervalMs = hasInProgress ? BUILD_POLL_MS : 15_000;

    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }

    const poll = (): void => {
      if (document.hidden) return;
      fetchOrLogin(`/api/projects/${params.id}`)
        .then((res) => res.json())
        .then((data) => {
          if (data?.success && data.data) {
            const updated = data.data as ProjectDetail;
            setProject((prev) => {
              if (prev) {
                for (const dep of updated.deployments) {
                  const prev_dep = prev.deployments.find((d) => d.id === dep.id);
                  if (
                    prev_dep &&
                    (prev_dep.status === 'BUILDING' || prev_dep.status === 'QUEUED') &&
                    !toastedDeploymentsRef.current.has(dep.id)
                  ) {
                    if (dep.status === 'FAILED') {
                      toastedDeploymentsRef.current.add(dep.id);
                      toast.error('Build failed', {
                        description: `Deployment ${dep.id.slice(0, 8)} failed. Check the logs for details.`,
                      });
                    } else if (dep.status === 'DEPLOYED') {
                      toastedDeploymentsRef.current.add(dep.id);
                      toast.success('Deployed successfully', {
                        description: `Deployment ${dep.id.slice(0, 8)} is now live.`,
                      });
                    }
                  }
                }
              }
              return updated;
            });
          }
        })
        .catch(() => { });
    };
    pollRef.current = setInterval(poll, intervalMs);
    document.addEventListener('visibilitychange', poll);

    return () => {
      document.removeEventListener('visibilitychange', poll);
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [hasInProgress, params.id]);

  const handleDeploy = useCallback(() => {
    resetDeploy();
    void executeDeploy({
      url: `/api/projects/${params.id}/deploy`,
      method: 'POST',
    }).then((result) => {
      if (result) {
        fetchProject();
        const queued = (result.data as { data?: { queued?: boolean } })?.data?.queued;
        setDeployMessage(queued ? 'Queued — will start after current build.' : 'Deployment started.');
        setTimeout(() => setDeployMessage(null), 4000);
      }
    });
  }, [params.id, executeDeploy, resetDeploy, fetchProject]);

  if (loading) return panelLoading();

  if (error || !project) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" asChild>
          <Link href="/dashboard">
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to dashboard
          </Link>
        </Button>
        <Card>
          <CardHeader>
            <CardTitle as="h1">Error</CardTitle>
            <CardDescription>{error ?? 'Project not found'}</CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  const framework = frameworkOf(project.type);
  const latestDeployment = project.deployments[0];
  const isInProgress = latestDeployment?.status === 'QUEUED' || latestDeployment?.status === 'BUILDING';

  return (
    <div className="space-y-6">
      {/* React hoists this into <head> ahead of the segment's metadata title, and removes it on unmount. */}
      <title>{`${project.name}${TITLE_SUFFIX}`}</title>
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 mt-1" asChild>
            <Link href="/dashboard" aria-label="Back to dashboard">
              <ArrowLeft className="h-4 w-4" />
            </Link>
          </Button>
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <h1 className="text-xl sm:text-2xl font-bold truncate">{project.name}</h1>
              <FrameworkLogo framework={framework} size={22} />
            </div>
            <p className="text-sm text-muted-foreground mt-1">
              /{project.slug} &middot; Created {formatDate(project.createdAt)}
            </p>
          </div>
        </div>
      </div>

      {/* Sidebar + Content */}
      <div className="flex flex-col gap-6 lg:flex-row">
        <Sidebar active={activeTab} onSelect={selectTab} />

        <div className="min-w-0 flex-1">
          {panel('overview', (
            <OverviewPanel
              project={project}
              deployError={deployError}
              isInProgress={isInProgress}
              onRetried={fetchProject}
            />
          ))}
          {/* Unmounts on switch: an open build log holds a live stream, and running builds tick every second. */}
          {activeTab === 'deployments' && (
            <DeploymentsPanel
              project={project}
              isInProgress={isInProgress}
              onRetried={fetchProject}
              onDeploy={handleDeploy}
              deploying={deploying}
              deployMessage={deployMessage}
              deployError={deployError}
            />
          )}
          {/* Unmounts on switch: it has nothing to type into, and each visit loads fresh numbers. */}
          {activeTab === 'analytics' && (
            <AnalyticsPanel projectId={project.id} />
          )}
          {panel('env', (
            <EnvVarsPanel
              projectId={project.id}
              isUpload={project.source === 'UPLOAD'}
              latestDeploymentId={latestDeployment?.id}
              latestDeploymentStatus={latestDeployment?.status}
              active={activeTab === 'env'}
              // Same conditions as the Redeploy button on the Deployments tab, where the result shows.
              onRedeploy={project.source !== 'UPLOAD' && !project.stoppedAt ? () => {
                selectTab('deployments');
                handleDeploy();
              } : undefined}
            />
          ))}
          {panel('domains', (
            <DomainsPanel projectId={project.id} active={activeTab === 'domains'} />
          ))}
          {panel('publish', (
            <PublishPanel
              projectId={project.id}
              projectName={project.name}
              projectSlug={project.slug}
              defaultLiveUrl={project.liveDeployment ? getProjectUrl(project.slug, project.liveDeployment.containerPort) : ''}
              defaultRepoUrl={project.githubUrl ?? ''}
              inBatch={Boolean(project.cohortId)}
            />
          ))}
          {panel('settings', (
            <SettingsPanel
              project={project}
              onUpdated={fetchProject}
            />
          ))}
          {panel('advanced', (
            <AdvancedPanel project={project} />
          ))}
        </div>
      </div>
    </div>
  );
}
