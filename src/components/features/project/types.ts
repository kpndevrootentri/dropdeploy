/** How often the project page polls while a build runs; the build log reloads at this pace after its stream fails. */
export const BUILD_POLL_MS = 2500;

export interface Deployment {
  id: string;
  status: string;
  subdomain: string | null;
  containerPort: number | null;
  buildStep: string | null;
  failureReason: string | null;
  commitHash: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  /** Set while the deployment's image is kept, i.e. it can be rolled back to. */
  imageTag: string | null;
  rollbackOfId: string | null;
}

export interface ProjectDetail {
  id: string;
  name: string;
  /** The batch the project is in, if any. */
  cohortId: string | null;
  slug: string;
  description: string | null;
  source: string;
  type: string;
  githubUrl: string | null;
  branch: string;
  isPrivate: boolean;
  useStaticHosting: boolean;
  autoDeploy: boolean;
  /** Visitor analytics: off, server (proxy counts only) or full. */
  analytics: 'off' | 'server' | 'full';
  stoppedAt?: string | null;
  /** Set by the health sweep while the live container is not answering. */
  unhealthySince?: string | null;
  healthReason?: string | null;
  createdAt: string;
  updatedAt: string;
  deployments: Deployment[];
  /** The deployment the site serves, which may be older than `deployments`; null when none does. */
  liveDeployment: Deployment | null;
  /** Commit of the newest successful deployment older than `deployments`. */
  previousDeployedCommit?: string | null;
}

export type { ProjectType as FrameworkType } from '@/types/project.types';
export type Tab = 'overview' | 'deployments' | 'analytics' | 'env' | 'domains' | 'settings' | 'advanced' | 'publish';

export interface VisitorStats {
  visitors: number;
  views: number;
  sessions: number;
  pagesPerSession: number | null;
  /** Share of sessions with a single view. */
  bounceRate: number | null;
}

export interface BreakdownItem { key: string | null; count: number }

export interface VisitorsData {
  mode: ProjectDetail['analytics'];
  days: number;
  retentionDays: number;
  /** Longer ranges (180, 365) the daily totals have data for. */
  historyRanges: number[];
  summary: VisitorStats;
  /** The range before, as long as this one; null when retention does not reach back that far. */
  previous: VisitorStats | null;
  viewsByDay: { date: string; count: number }[];
  /** When successful deploys in the range completed, oldest first. */
  deploys: string[];
  /** Top 10 per list: pages, entryPages, exitPages, channels, referrers, campaigns, countries, devices, browsers, os, notFound. */
  breakdowns: Partial<Record<string, BreakdownItem[]>>;
  health: { views: number; errors: number; errorRate: number | null; p95Ms: number | null };
}

export interface AnalyticsData {
  totalDeployments: number;
  deploysThisWeek: number;
  successRate: number | null;
  avgBuildMs: number | null;
  liveSinceMs: number | null;
  deploysByDay: { date: string; total: number; succeeded: number; failed: number }[];
  recentBuildTimes: { createdAt: string; durationMs: number; status: string }[];
  visitors: VisitorsData;
}
