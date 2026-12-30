'use client';

import { use, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { BadgeCheck, ExternalLink, Globe, ScrollText, Search, Users, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CopyValue } from '@/components/ui/copy-value';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { apiRequest } from '@/lib/api-request';
import { Input } from '@/components/ui/input';
import { Pagination } from '@/components/ui/pagination';
import { NoPasswordPill, StagePill, batchStage } from '@/components/admin/batch-status';
import { cn, formatDate, formatDateTime, formatRelative, formatStatus } from '@/lib/utils';
import { AddStudentsDialog } from '@/components/features/add-students-dialog';
import { getProjectUrl } from '@/components/ui/framework-logo';
import { DeploymentFailure, isOlderVersionLive } from '@/components/features/deployment-failure';
import { TITLE_SUFFIX } from '@/lib/json-ld';
import { HUB_STATUS_LABELS, type HubReviewStatus } from '@/lib/hub-checks';

/** GET /api/cohorts/[cohortId]: joinLink is null while joining is closed. */
interface BatchView {
  cohort: { id: string; name: string; program: string; startsAt: string; endsAt: string; archivedAt: string | null };
  joinLink: string | null;
  students: Array<{ userId: string; email: string; name: string | null; joinedAt: string; passwordSet: boolean; projectCount: number }>;
}

interface CohortProject {
  id: string;
  name: string;
  slug: string;
  type: string;
  isPrivate: boolean;
  stoppedAt: string | null;
  user: { id: string; email: string; name: string | null };
  /** Hub review state; null until the student saves showcase details. */
  showcase: { reviewStatus: HubReviewStatus; isPublished: boolean; submittedAt: string | null; reviewedAt: string | null; verifiedAt: string | null } | null;
  deployments: Array<{
    id: string; status: string; containerPort: number | null; createdAt: string;
    buildStep: string | null; failureReason: string | null;
  }>;
  /** The deployment the site serves, which may be older than the latest; null when none does. */
  liveDeployment: { id: string; containerPort: number | null } | null;
}

interface DeploymentRow {
  id: string;
  status: string;
  createdAt: string;
}

interface BuildLog {
  id: string;
  status: string;
  buildLog: string | null;
}

const STATUS_STYLE: Record<string, string> = {
  DEPLOYED: 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200',
  FAILED: 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200',
  BUILDING: 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200',
  QUEUED: 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200',
};

const HUB_STYLE: Record<HubReviewStatus, string> = {
  DRAFT: 'bg-muted text-muted-foreground',
  SUBMITTED: 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200',
  CHANGES_REQUESTED: 'bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200',
  VERIFIED: 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200',
};

function HubStatus({ showcase }: { showcase: CohortProject['showcase'] }): React.ReactElement {
  if (!showcase) return <span className="text-xs text-muted-foreground">Not submitted</span>;
  return (
    <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${HUB_STYLE[showcase.reviewStatus]}`}>
      {HUB_STATUS_LABELS[showcase.reviewStatus]}
    </span>
  );
}

function Status({ status }: { status: string }): React.ReactElement {
  return (
    <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${STATUS_STYLE[status] ?? 'bg-muted text-muted-foreground'}`}>
      {formatStatus(status)}
    </span>
  );
}

type Tab = 'projects' | 'students';
type ProjectFilter = 'all' | 'live' | 'failed' | 'never' | 'review';

const PAGE_SIZE = 25;

const PROJECT_FILTERS: Record<ProjectFilter, (p: CohortProject) => boolean> = {
  all: () => true,
  // What a visitor can open right now: a stopped site keeps its live row but is not served.
  live: (p) => !!p.liveDeployment && !p.stoppedAt,
  failed: (p) => p.deployments[0]?.status === 'FAILED',
  never: (p) => p.deployments.length === 0,
  review: (p) => p.showcase?.reviewStatus === 'SUBMITTED',
};

/** Oldest submission first: the order mentors review in. */
const bySubmitted = (a: CohortProject, b: CohortProject): number =>
  (a.showcase?.submittedAt ?? '').localeCompare(b.showcase?.submittedAt ?? '');

/** Newest deploy first; never-deployed projects last. */
const byLatestDeploy = (a: CohortProject, b: CohortProject): number =>
  (b.deployments[0]?.createdAt ?? '').localeCompare(a.deployments[0]?.createdAt ?? '');

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A count that also filters the list below it. */
function Tile({ label, value, tone, pressed, onClick }: {
  label: string;
  value: number;
  tone?: string;
  pressed: boolean;
  onClick: () => void;
}): React.ReactElement {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        'rounded-lg border bg-card p-3 text-left transition-colors hover:bg-muted/50',
        pressed && 'border-foreground ring-1 ring-foreground',
      )}
    >
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={cn('mt-1 text-2xl font-semibold tabular-nums', value > 0 && tone)}>{value}</div>
    </button>
  );
}

function FilterChip({ children, onClear }: { children: React.ReactNode; onClear: () => void }): React.ReactElement {
  return (
    <div className="flex w-fit items-center gap-1 rounded-full border bg-muted/50 py-0.5 pl-3 pr-1 text-xs">
      {children}
      <button type="button" onClick={onClear} aria-label="Clear filter" className="rounded-full p-1 hover:bg-muted">
        <X className="h-3 w-3" aria-hidden />
      </button>
    </div>
  );
}

function LoadingSkeleton(): React.ReactElement {
  const block = 'rounded-md bg-muted motion-safe:animate-pulse';
  return (
    <div className="max-w-6xl space-y-6" aria-busy="true">
      <span className="sr-only">Loading…</span>
      <div className="space-y-2"><div className={`${block} h-4 w-28`} /><div className={`${block} h-7 w-72`} /><div className={`${block} h-4 w-96 max-w-full`} /></div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className={`${block} h-20`} />)}
      </div>
      <div className={`${block} h-72`} />
    </div>
  );
}

/** Mentors of the batch and admins: students, adding students, and read-only projects. The API answers everyone else with a 404. */
export default function BatchProjectsPage({ params }: { params: Promise<{ cohortId: string }> }): React.ReactElement {
  const { cohortId } = use(params);
  const [batch, setBatch] = useState<BatchView | null>(null);
  const [projects, setProjects] = useState<CohortProject[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [logsFor, setLogsFor] = useState<CohortProject | null>(null);
  const [deployments, setDeployments] = useState<DeploymentRow[] | null>(null);
  const [log, setLog] = useState<BuildLog | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  /** The deployment whose log was asked for last, so Retry can ask again. */
  const logIdRef = useRef<string | null>(null);
  /** Numbers each request, so a reply that comes back after a later request is dropped. */
  const requestRef = useRef(0);

  // ?tab=students opens the Students tab, so a refresh or a shared link keeps it.
  const tabParam = useSearchParams().get('tab');
  const [tab, setTab] = useState<Tab>(tabParam === 'students' ? 'students' : 'projects');
  const [filter, setFilter] = useState<ProjectFilter>('all');
  /** From a student's project count: only that student's projects. */
  const [studentId, setStudentId] = useState<string | null>(null);
  const [noPasswordOnly, setNoPasswordOnly] = useState(false);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  // "12m ago" is measured from when the page opened; a reload refreshes it.
  const [now] = useState(() => Date.now());

  const loadBatch = useCallback(() => apiRequest<BatchView>(`/api/cohorts/${cohortId}`).then(setBatch), [cohortId]);

  useEffect(() => {
    loadBatch().catch((e: Error) => setError(e.message));
  }, [loadBatch]);

  const loadProjects = useCallback(
    () => apiRequest<CohortProject[]>(`/api/cohorts/${cohortId}/projects`).then(setProjects),
    [cohortId],
  );

  useEffect(() => {
    loadProjects().catch((e: Error) => setError(e.message));
  }, [loadProjects]);

  const base = (projectId: string): string => `/api/cohorts/${cohortId}/projects/${projectId}/deployments`;

  const showLog = (projectId: string, deploymentId: string): void => {
    const request = ++requestRef.current;
    logIdRef.current = deploymentId;
    setLog(null);
    setLogError(null);
    apiRequest<BuildLog>(`${base(projectId)}/${deploymentId}/log`)
      .then((buildLog) => { if (requestRef.current === request) setLog(buildLog); })
      .catch((e: Error) => { if (requestRef.current === request) setLogError(e.message); });
  };

  const openLogs = (project: CohortProject): void => {
    const request = ++requestRef.current;
    logIdRef.current = null;
    setLogsFor(project);
    setDeployments(null);
    setLog(null);
    setLogError(null);
    apiRequest<DeploymentRow[]>(base(project.id))
      .then((rows) => {
        if (requestRef.current !== request) return;
        setDeployments(rows);
        if (rows[0]) showLog(project.id, rows[0].id);
      })
      .catch((e: Error) => { if (requestRef.current === request) setLogError(e.message); });
  };

  const retryLog = (): void => {
    if (!logsFor) return;
    if (logIdRef.current) showLog(logsFor.id, logIdRef.current);
    else openLogs(logsFor);
  };

  // Written back without a history entry, like the project page's tabs.
  const selectTab = (next: Tab): void => {
    setTab(next);
    setPage(1);
    const url = new URL(window.location.href);
    if (next === 'projects') url.searchParams.delete('tab');
    else url.searchParams.set('tab', next);
    window.history.replaceState(null, '', url.href);
  };

  // A tile or a student's project count starts a fresh filter, so an earlier search must not narrow it.
  const showProjects = (next: ProjectFilter, student: string | null = null): void => {
    selectTab('projects');
    setQuery('');
    setFilter(next);
    setStudentId(student);
  };

  const showNoPassword = (): void => {
    selectTab('students');
    setQuery('');
    setNoPasswordOnly(true);
  };

  if (error) return <><h1 className="sr-only">Batch</h1><p className="text-sm text-destructive" role="alert">{error}</p></>;
  if (!batch || !projects) return <LoadingSkeleton />;
  const { cohort, joinLink, students } = batch;
  const stage = batchStage(cohort);

  const q = query.trim().toLowerCase();
  const matches = (...fields: Array<string | null>): boolean => !q || fields.some((f) => f?.toLowerCase().includes(q));
  const latestByStudent = new Map<string, CohortProject['deployments'][number]>();
  for (const p of projects) {
    const latest = p.deployments[0];
    const seen = latestByStudent.get(p.user.id);
    if (latest && (!seen || latest.createdAt > seen.createdAt)) latestByStudent.set(p.user.id, latest);
  }
  const filterStudent = studentId ? students.find((s) => s.userId === studentId) : undefined;
  const shownProjects = projects
    .filter((p) => PROJECT_FILTERS[filter](p) && (!studentId || p.user.id === studentId) && matches(p.name, p.user.name, p.user.email))
    .sort(filter === 'review' ? bySubmitted : byLatestDeploy);
  const shownStudents = students.filter((s) => (!noPasswordOnly || !s.passwordSet) && matches(s.name, s.email));
  const total = tab === 'projects' ? shownProjects.length : shownStudents.length;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const shownPage = Math.min(page, pageCount);
  const pageSlice = <T,>(rows: T[]): T[] => rows.slice((shownPage - 1) * PAGE_SIZE, shownPage * PAGE_SIZE);
  const count = (f: ProjectFilter): number => projects.filter(PROJECT_FILTERS[f]).length;
  const tilePressed = (f: ProjectFilter): boolean => tab === 'projects' && filter === f && !studentId;
  const waiting = projects.filter(PROJECT_FILTERS.review).sort(bySubmitted);
  const reviewHref = (projectId: string): string => `/dashboard/batches/${cohortId}/review/${projectId}`;

  return (
    <div className="max-w-6xl space-y-6">
      <title>{`${cohort.name}${TITLE_SUFFIX}`}</title>
      <div className="space-y-3">
        <Link href="/dashboard/batches" className="text-sm text-muted-foreground hover:text-foreground">← Your batches</Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight">{cohort.name}</h1>
              <StagePill stage={stage} />
            </div>
            <p className="text-sm text-muted-foreground">
              {cohort.program} · {formatDate(cohort.startsAt)} – {formatDate(cohort.endsAt)} · {plural(students.length, 'student')}
            </p>
          </div>
          {stage !== 'Archived' && (
            <Button size="sm" onClick={() => setAdding(true)}>
              <Users className="mr-1 h-4 w-4" aria-hidden />Add students
            </Button>
          )}
        </div>
        <div className="max-w-lg">
          {joinLink ? (
            // Rendered only after the client fetch, so window is defined.
            <CopyValue label="Join link" hint="students sign up and join with it" value={`${window.location.origin}${joinLink}`} />
          ) : (
            <p className="text-sm text-muted-foreground">
              {stage === 'Archived'
                ? 'This batch is archived.'
                : stage === 'Ended'
                  ? 'This batch has ended, so its join link no longer works.'
                  : 'Joining is closed. Add students by email, or ask an admin to open joining.'}
            </p>
          )}
        </div>
      </div>

      {waiting.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-500/30 bg-blue-50/50 px-4 py-3 dark:bg-blue-950/20">
          <div>
            <p className="text-sm font-medium">{waiting.length === 1 ? '1 project is waiting for you' : `${waiting.length} projects are waiting for you`}</p>
            <p className="text-xs text-muted-foreground">{waiting[0].name} was sent first. You can only verify projects from your own batches, and never your own work.</p>
          </div>
          <Button size="sm" asChild>
            <Link href={reviewHref(waiting[0].id)}>Start reviewing</Link>
          </Button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Tile label="All projects" value={projects.length} pressed={tilePressed('all')} onClick={() => showProjects('all')} />
        <Tile label="Live" value={count('live')} tone="text-green-700 dark:text-green-400" pressed={tilePressed('live')} onClick={() => showProjects('live')} />
        <Tile label="Failed latest build" value={count('failed')} tone="text-red-700 dark:text-red-400" pressed={tilePressed('failed')} onClick={() => showProjects('failed')} />
        <Tile label="Never deployed" value={count('never')} pressed={tilePressed('never')} onClick={() => showProjects('never')} />
        <Tile label="Waiting for review" value={waiting.length} tone="text-blue-700 dark:text-blue-400" pressed={tilePressed('review')} onClick={() => showProjects('review')} />
        <Tile
          label="Haven't set a password"
          value={students.filter((s) => !s.passwordSet).length}
          tone="text-amber-700 dark:text-amber-400"
          pressed={tab === 'students' && noPasswordOnly}
          onClick={showNoPassword}
        />
      </div>

      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b">
          <nav aria-label="Batch sections" className="flex gap-6">
            {(['projects', 'students'] as const).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => selectTab(key)}
                aria-current={tab === key ? 'page' : undefined}
                className={cn(
                  '-mb-px flex items-center gap-2 border-b-2 px-1 py-2.5 text-sm font-medium transition-colors',
                  tab === key ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                {key === 'projects' ? 'Projects' : 'Students'}
                <span className="rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums text-muted-foreground">
                  {key === 'projects' ? projects.length : students.length}
                </span>
              </button>
            ))}
          </nav>
          <div className="relative mb-2 w-full sm:w-72">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              type="search"
              value={query}
              onChange={(e) => { setQuery(e.target.value); setPage(1); }}
              placeholder={tab === 'projects' ? 'Search by student or project' : 'Search students'}
              aria-label={tab === 'projects' ? 'Search by student or project' : 'Search students'}
              className="pl-8"
            />
          </div>
        </div>

        {tab === 'projects' ? (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">Read-only. Environment variables and the terminal stay with each student.</p>
            {filterStudent && (
              <FilterChip onClear={() => { setStudentId(null); setPage(1); }}>
                Projects by {filterStudent.name ?? filterStudent.email}
              </FilterChip>
            )}
            <div className="relative overflow-x-auto rounded-lg border">
              {/* relative: keeps the sr-only caption inside the scroll box, so phones get no page-wide scroll. */}
              <table className="w-full text-sm border-collapse">
                <caption className="sr-only">Projects in {cohort.name}</caption>
                <thead>
                  <tr className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                    <th className="hidden px-4 py-2.5 font-medium sm:table-cell">Student</th>
                    <th className="px-4 py-2.5 font-medium">Project</th>
                    <th className="px-4 py-2.5 font-medium">Latest deploy</th>
                    <th className="hidden px-4 py-2.5 font-medium md:table-cell">When</th>
                    <th className="hidden px-4 py-2.5 font-medium md:table-cell">Hub status</th>
                    <th className="px-4 py-2.5 text-right font-medium"><span className="sr-only sm:not-sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {pageSlice(shownProjects).map((p) => {
                    const latest = p.deployments[0];
                    const live = p.liveDeployment;
                    return (
                      <tr key={p.id} className="border-b align-top last:border-0">
                        <td className="hidden px-4 py-3 sm:table-cell">
                          <div className="font-medium">{p.user.name ?? p.user.email}</div>
                          {p.user.name && <div className="text-xs text-muted-foreground">{p.user.email}</div>}
                        </td>
                        <td className="px-4 py-3">
                          {p.name}
                          <div className="text-xs text-muted-foreground">{p.type}{p.isPrivate ? ' · private' : ''}</div>
                          <div className="text-xs text-muted-foreground sm:hidden">{p.user.name ?? p.user.email}</div>
                          {p.showcase && <div className="mt-1 md:hidden"><HubStatus showcase={p.showcase} /></div>}
                        </td>
                        <td className="px-4 py-3">
                          {latest ? <Status status={latest.status} /> : <span className="text-xs text-muted-foreground">Never deployed</span>}
                          {latest?.status === 'FAILED' && (
                            <DeploymentFailure buildStep={latest.buildStep} failureReason={latest.failureReason} className="mt-1 max-w-40 line-clamp-1 sm:max-w-xs" />
                          )}
                          {isOlderVersionLive(latest, live, p.stoppedAt) && (
                            <div className="mt-1 text-xs text-muted-foreground">Previous version still live.</div>
                          )}
                          {latest && <div className="mt-1 text-xs text-muted-foreground md:hidden">{formatRelative(latest.createdAt, now)}</div>}
                        </td>
                        <td className="hidden whitespace-nowrap px-4 py-3 text-xs text-muted-foreground md:table-cell">
                          {latest ? <time dateTime={latest.createdAt} title={formatDateTime(latest.createdAt)}>{formatRelative(latest.createdAt, now)}</time> : '—'}
                        </td>
                        <td className="hidden px-4 py-3 md:table-cell">
                          <HubStatus showcase={p.showcase} />
                          {(p.showcase?.reviewedAt ?? p.showcase?.submittedAt) && (
                            <div className="mt-1 text-xs text-muted-foreground">{formatDate(p.showcase?.reviewedAt ?? p.showcase?.submittedAt ?? '')}</div>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center justify-end gap-1">
                            {p.showcase && (
                              <Link
                                href={reviewHref(p.id)}
                                className="inline-flex items-center gap-1 rounded-md p-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground sm:px-2 sm:py-1.5"
                              >
                                <BadgeCheck className="w-3.5 h-3.5" aria-hidden="true" />
                                <span className="sr-only sm:not-sr-only">{p.showcase.reviewStatus === 'SUBMITTED' ? 'Review' : 'Details'}</span>
                              </Link>
                            )}
                            {p.showcase?.reviewStatus === 'VERIFIED' && p.showcase.isPublished && (
                              <a
                                href={`/explore/${p.slug}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 rounded-md p-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground sm:px-2 sm:py-1.5"
                              >
                                <Globe className="w-3.5 h-3.5" aria-hidden="true" /><span className="sr-only sm:not-sr-only">View on hub</span>
                              </a>
                            )}
                            {live && !p.stoppedAt && (
                              <a
                                href={getProjectUrl(p.slug, live.containerPort)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 rounded-md p-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground sm:px-2 sm:py-1.5"
                              >
                                {/* Icon-only on phones, so the project column keeps its width. */}
                                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" /><span className="sr-only sm:not-sr-only">Open site</span>
                              </a>
                            )}
                            {latest && (
                              <button
                                type="button"
                                onClick={() => openLogs(p)}
                                className="inline-flex items-center gap-1 rounded-md p-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground sm:px-2 sm:py-1.5"
                              >
                                <ScrollText className="w-3.5 h-3.5" aria-hidden="true" /><span className="sr-only sm:not-sr-only">Build logs</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {shownProjects.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-muted-foreground">
                        {projects.length === 0 ? 'No projects in this batch yet.' : 'No projects match.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {noPasswordOnly && (
              <FilterChip onClear={() => { setNoPasswordOnly(false); setPage(1); }}>
                Only students who haven&apos;t set a password
              </FilterChip>
            )}
            <div className="relative overflow-x-auto rounded-lg border">
              <table className="w-full text-sm border-collapse">
                <caption className="sr-only">Students in {cohort.name}</caption>
                <thead>
                  <tr className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                    <th className="px-4 py-2.5 font-medium">Student</th>
                    <th className="hidden px-4 py-2.5 font-medium sm:table-cell">Joined</th>
                    <th className="hidden px-4 py-2.5 font-medium md:table-cell">Latest deploy</th>
                    <th className="px-4 py-2.5 text-right font-medium">Projects</th>
                  </tr>
                </thead>
                <tbody>
                  {pageSlice(shownStudents).map((s) => {
                    const latest = latestByStudent.get(s.userId);
                    return (
                      <tr key={s.userId} className="border-b align-top last:border-0">
                        <td className="min-w-48 px-4 py-3">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="font-medium">{s.name ?? s.email}</span>
                            {!s.passwordSet && <NoPasswordPill />}
                          </div>
                          {s.name && <div className="text-xs text-muted-foreground">{s.email}</div>}
                        </td>
                        <td className="hidden whitespace-nowrap px-4 py-3 text-xs sm:table-cell">{formatDate(s.joinedAt)}</td>
                        <td className="hidden whitespace-nowrap px-4 py-3 text-xs text-muted-foreground md:table-cell">
                          {latest ? `${formatStatus(latest.status)} · ${formatRelative(latest.createdAt, now)}` : 'No deploys yet'}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {s.projectCount > 0 ? (
                            <button
                              type="button"
                              onClick={() => showProjects('all', s.userId)}
                              className="text-sm underline underline-offset-4 hover:text-foreground"
                            >
                              {plural(s.projectCount, 'project')}
                            </button>
                          ) : (
                            <span className="text-sm text-muted-foreground">None</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {shownStudents.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-8 text-center text-muted-foreground">
                        {students.length === 0 ? 'No students yet.' : 'No students match.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {total > PAGE_SIZE && (
          <Pagination page={shownPage} pageCount={pageCount} total={total} pageSize={PAGE_SIZE} onPageChange={setPage} />
        )}
      </section>

      {/* A failed reload must not replace the page: the dialog may hold links shown only once. */}
      <AddStudentsDialog
        cohortId={cohortId}
        open={adding}
        onOpenChange={setAdding}
        onDone={() => Promise.all([loadBatch(), loadProjects()]).catch((e: Error) => toast.error(e.message))}
      />

      <Dialog open={logsFor !== null} onOpenChange={(open) => !open && setLogsFor(null)}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>{logsFor?.name}: build logs</DialogTitle>
            <DialogDescription>The last 10 deployments. Pick one to read its log.</DialogDescription>
          </DialogHeader>
          {logsFor && deployments && (
            <div className="flex flex-wrap gap-1">
              {deployments.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => showLog(logsFor.id, d.id)}
                  aria-pressed={log?.id === d.id}
                  className={`px-2 py-1 rounded-md text-xs border ${log?.id === d.id ? 'bg-muted' : 'hover:bg-muted/50'}`}
                >
                  {formatDateTime(d.createdAt)} · {formatStatus(d.status)}
                </button>
              ))}
            </div>
          )}
          {logError ? (
            <div className="flex flex-wrap items-center gap-4">
              <p className="text-sm text-destructive" role="alert">{logError}</p>
              <Button size="xs" variant="outline" onClick={retryLog}>Retry</Button>
            </div>
          ) : (
            <pre className="max-h-[50vh] overflow-auto rounded-md bg-zinc-950 p-3 text-xs text-zinc-200 whitespace-pre-wrap break-words">
              {log ? log.buildLog || 'This deployment has no log.' : 'Loading…'}
            </pre>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
