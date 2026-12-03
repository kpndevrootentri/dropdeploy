'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { ProjectDetailsDrawer } from '@/components/admin/project-details-drawer';
import { formatBytes } from '@/lib/utils';
import {
  Users, FolderGit2, Rocket, Wifi, TrendingUp, Activity,
  BarChart2, Eye, Loader2, ExternalLink,
} from 'lucide-react';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface DayCount { date: string; count: number }
interface DeployDay { date: string; total: number; succeeded: number; failed: number }
interface DeviceBreakdown { mobile: number; desktop: number; bot: number; unknown: number }
interface AdminProject { id: string; name: string; user: { email: string } }
interface SiteHealth { views: number; errors: number; p95Ms: number | null }
interface RecentFailure {
  id: string; createdAt: string; buildStep: string | null; failureReason: string | null; project: AdminProject;
}

interface AdminAnalytics {
  range: number;
  users: { total: number; thisWeek: number; inRange: number; previous: number; byDay: DayCount[] };
  projects: {
    total: number; thisWeek: number; inRange: number; previous: number;
    byType: { type: string; count: number }[]; byDay: DayCount[];
  };
  deployments: {
    total: number; succeeded: number; failed: number;
    thisWeek: number; inRange: number; previous: number; successRate: number | null; byDay: DeployDay[];
    buildTimes: { p50Seconds: number | null; p95Seconds: number | null; count: number };
    failuresByStep: { step: string | null; count: number }[];
    recentFailures: RecentFailure[];
    outcomesByType: { type: string; succeeded: number; failed: number }[];
  };
  traffic: {
    totalHits: number; previous: number | null; hitsThisWeek: number; byDay: DayCount[]; deviceBreakdown: DeviceBreakdown;
    topProjects: { name: string; slug: string; hits: number }[];
    retentionDays: number;
    topReferrers: { host: string | null; count: number }[];
    topPages: { name: string; slug: string; path: string; count: number }[];
    /** Null while the daily bandwidth cap is off; sites is null when Redis did not answer. */
    bandwidthToday: { capBytes: number; sites: { name: string; slug: string; bytes: number }[] | null } | null;
  };
  health: {
    overall: SiteHealth;
    sites: (SiteHealth & AdminProject)[];
    downCount: number;
    /** The 20 down longest; downCount has them all. */
    downNow: (AdminProject & { unhealthySince: string; healthReason: string | null })[];
  };
  showcase: { total: number; published: number; totalViews: number; topByViews: { name: string; slug: string; viewCount: number }[] };
  activation: {
    funnel: { signedUp: number; createdProject: number; wentLive: number; gotTraffic: number };
    activeUsers: number;
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatShortDate(dateStr: string): string {
  const d = new Date(dateStr + 'T12:00:00');
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function errorRate({ views, errors }: SiteHealth): string {
  if (views === 0) return '—';
  const pct = (errors / views) * 100;
  // Keep small rates visible: 0.04% of a lot of page loads is still people seeing an error page.
  return `${pct > 0 && pct < 1 ? pct.toFixed(1) : Math.round(pct)}%`;
}

function formatMs(ms: number | null): string {
  if (ms === null) return '—';
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

const RANGES = [7, 14, 30, 90] as const;
/** A site past this share of its daily bandwidth cap shows red. */
const BANDWIDTH_WARN_SHARE = 0.8;

/** Label the first, middle and last bar, whatever the range. */
function showsLabel(i: number, n: number): boolean {
  return i === 0 || i === Math.floor((n - 1) / 2) || i === n - 1;
}

function formatDuration(seconds: number | null): string {
  if (seconds === null) return '—';
  // Round once up front, or 119.6 would read "1m 60s".
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  return `${Math.floor(total / 60)}m ${total % 60}s`;
}

// ---------------------------------------------------------------------------
// Chart: simple bar (single colour)
// ---------------------------------------------------------------------------

function SimpleBarChart({ days, color = 'bg-blue-500' }: { days: DayCount[]; color?: string }): React.ReactElement {
  const max = Math.max(...days.map((d) => d.count), 1);
  return (
    <div>
      <div className="flex items-end gap-px sm:gap-0.5 h-16">
        {days.map((day) => {
          const h = day.count > 0 ? Math.max((day.count / max) * 100, 8) : 0;
          return (
            <div key={day.date} className="flex-1 relative group flex flex-col justify-end h-full">
              {day.count > 0 ? (
                <div className={`w-full rounded-t-sm ${color} transition-opacity group-hover:opacity-70`} style={{ height: `${h}%` }} />
              ) : (
                <div className="w-full bg-border rounded-sm" style={{ height: '2px' }} />
              )}
              {day.count > 0 && (
                <div className="absolute bottom-full mb-1 left-1/2 -translate-x-1/2 hidden group-hover:flex flex-col items-center z-10 bg-popover border rounded px-2 py-1 text-xs whitespace-nowrap shadow-sm pointer-events-none">
                  <span className="font-medium">{formatShortDate(day.date)}</span>
                  <span>{day.count}</span>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex gap-px sm:gap-0.5 mt-0.5">
        {days.map((day, i) => (
          <div key={day.date} className="flex-1 text-center">
            {showsLabel(i, days.length) && (
              <span className="text-[10px] text-muted-foreground">{formatShortDate(day.date)}</span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Chart: deploy frequency (green/red/yellow)
// ---------------------------------------------------------------------------

function DeployBarChart({ days }: { days: DeployDay[] }): React.ReactElement {
  const max = Math.max(...days.map((d) => d.total), 1);
  return (
    <div>
      <div className="flex items-end gap-px sm:gap-0.5 h-16">
        {days.map((day) => {
          const h = day.total > 0 ? Math.max((day.total / max) * 100, 8) : 0;
          const color =
            day.total === 0 ? ''
            : day.failed === 0 ? 'bg-green-500'
            : day.succeeded === 0 ? 'bg-destructive'
            : 'bg-yellow-500';
          return (
            <div key={day.date} className="flex-1 relative group flex flex-col justify-end h-full">
              {day.total > 0 ? (
                <div className={`w-full rounded-t-sm ${color} transition-opacity group-hover:opacity-70`} style={{ height: `${h}%` }} />
              ) : (
                <div className="w-full bg-border rounded-sm" style={{ height: '2px' }} />
              )}
              {day.total > 0 && (
                <div className="absolute bottom-full mb-1 left-1/2 -translate-x-1/2 hidden group-hover:flex flex-col items-center z-10 bg-popover border rounded px-2 py-1 text-xs whitespace-nowrap shadow-sm pointer-events-none">
                  <span className="font-medium">{formatShortDate(day.date)}</span>
                  <span>{day.total} deploys</span>
                  {day.succeeded > 0 && <span className="text-success">{day.succeeded} ok</span>}
                  {day.failed > 0 && <span className="text-destructive">{day.failed} failed</span>}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex gap-px sm:gap-0.5 mt-0.5">
        {days.map((day, i) => (
          <div key={day.date} className="flex-1 text-center">
            {showsLabel(i, days.length) && (
              <span className="text-[10px] text-muted-foreground">{formatShortDate(day.date)}</span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Stat card
// ---------------------------------------------------------------------------

function StatCard({
  label, value, sub, icon, accent,
}: {
  label: string;
  value: string | number;
  sub?: React.ReactNode;
  icon: React.ReactNode;
  accent?: string;
}): React.ReactElement {
  return (
    <Card>
      <CardContent className="pt-5 pb-4">
        <div className={`flex items-center gap-2 mb-2 ${accent ?? 'text-muted-foreground'}`}>
          {icon}
          <p className="text-xs uppercase tracking-wide">{label}</p>
        </div>
        <p className="text-2xl font-bold tabular-nums">{value}</p>
        {sub && <p className="text-xs text-muted-foreground mt-0.5">{sub}</p>}
      </CardContent>
    </Card>
  );
}

/** This range's count against the one before it; nothing when there is no earlier range to compare. */
function Change({ current, previous, range }: { current: number; previous: number | null; range: number }): React.ReactElement | null {
  if (previous === null || (previous === 0 && current === 0)) return null;
  if (previous === 0) return <span className="text-green-600">up from 0</span>;
  const pct = Math.round(((current - previous) / previous) * 100);
  if (pct === 0) return <span>same as the {range}d before</span>;
  return (
    <span className={pct > 0 ? 'text-green-600' : 'text-destructive'}>
      <span aria-hidden="true">{pct > 0 ? '▲' : '▼'}</span> {Math.abs(pct)}%
      <span className="sr-only"> {pct > 0 ? 'more' : 'fewer'} than the {range} days before</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Horizontal bar (for framework / device breakdown)
// ---------------------------------------------------------------------------

/** A labelled bar filled to count / max; `text` replaces the count shown at the end. */
function HorizBar({
  label, count, max, color = 'bg-primary', track = 'bg-muted', text,
}: {
  label: string;
  count: number;
  max: number;
  color?: string;
  track?: string;
  text?: string;
}): React.ReactElement {
  const pct = max > 0 ? Math.min(100, Math.round((count / max) * 100)) : 0;
  return (
    <div className="flex items-center gap-3">
      <span className="text-xs text-muted-foreground w-24 shrink-0 truncate" title={label}>{label}</span>
      <div className={`flex-1 h-2 rounded-full ${track} overflow-hidden`}>
        <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <span className={`text-xs tabular-nums text-muted-foreground text-right shrink-0 ${text === undefined ? 'w-10' : 'w-24'}`}>
        {text ?? count.toLocaleString()}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main page
// ---------------------------------------------------------------------------

export default function AdminAnalyticsPage(): React.ReactElement {
  const [data, setData] = useState<AdminAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<(typeof RANGES)[number]>(14);
  const [detailsFor, setDetailsFor] = useState<AdminProject | null>(null);

  useEffect(() => {
    // A slower answer for an earlier range must not overwrite the one now selected.
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    fetch(`/api/admin/analytics?days=${range}`, { signal: controller.signal })
      .then((r) => r.json())
      .then((res: { success: boolean; data?: AdminAnalytics; error?: { message: string } }) => {
        if (controller.signal.aborted) return;
        if (res.success && res.data) setData(res.data);
        else setError(res.error?.message ?? 'Failed to load');
      })
      .catch(() => { if (!controller.signal.aborted) setError('Failed to load analytics'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [range]);

  // Keep the last result on screen while another range loads.
  if (loading && !data) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!data) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Analytics</CardTitle>
          <CardDescription className="text-destructive">{error ?? 'No data'}</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const successPct = data.deployments.successRate !== null
    ? `${Math.round(data.deployments.successRate * 100)}%`
    : '—';

  const maxFrameworkCount = Math.max(...data.projects.byType.map((t) => t.count), 1);
  const maxDevice = Math.max(...Object.values(data.traffic.deviceBreakdown), 1);

  const deviceLabels: Record<keyof DeviceBreakdown, string> = {
    desktop: 'Desktop',
    mobile: 'Mobile',
    bot: 'Bot / Crawler',
    unknown: 'Unknown',
  };

  const maxStepFailures = Math.max(...data.deployments.failuresByStep.map((f) => f.count), 1);
  const maxProjectHits = Math.max(...data.traffic.topProjects.map((p) => p.hits), 1);
  const maxReferrer = Math.max(...data.traffic.topReferrers.map((referrer) => referrer.count), 1);
  const bandwidth = data.traffic.bandwidthToday;

  return (
    <div className="space-y-8">

      {/* ── Range picker ── */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          Charts, traffic, builds and activation cover the last {data.range} days (UTC), with the change from the {data.range} days
          before, and proxy traffic is kept for {data.traffic.retentionDays} days. User, project, deploy and showcase totals are
          all-time.
        </p>
        <div className="flex items-center gap-2">
          {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-label="Loading" />}
          <div role="group" aria-label="Date range" className="inline-flex rounded-md border p-0.5">
            {RANGES.map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={range === r}
                onClick={() => setRange(r)}
                className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors ${
                  range === r ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {r}d
              </button>
            ))}
          </div>
        </div>
      </div>
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}

      {/* ── Summary stat cards ── */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <StatCard
          label="Total users"
          value={data.users.total.toLocaleString()}
          sub={<>+{data.users.inRange} in {data.range}d <Change current={data.users.inRange} previous={data.users.previous} range={data.range} /></>}
          icon={<Users className="h-3.5 w-3.5" />}
        />
        <StatCard
          label="Total projects"
          value={data.projects.total.toLocaleString()}
          sub={<>+{data.projects.inRange} in {data.range}d <Change current={data.projects.inRange} previous={data.projects.previous} range={data.range} /></>}
          icon={<FolderGit2 className="h-3.5 w-3.5" />}
        />
        <StatCard
          label="Total deploys"
          value={data.deployments.total.toLocaleString()}
          sub={<>{data.deployments.inRange} in {data.range}d <Change current={data.deployments.inRange} previous={data.deployments.previous} range={data.range} /></>}
          icon={<Rocket className="h-3.5 w-3.5" />}
        />
        <StatCard
          label={`Proxy traffic (${data.range}d)`}
          value={data.traffic.totalHits.toLocaleString()}
          sub={<>{data.traffic.hitsThisWeek.toLocaleString()} this week <Change current={data.traffic.totalHits} previous={data.traffic.previous} range={data.range} /></>}
          icon={<Wifi className="h-3.5 w-3.5" />}
        />
      </div>

      {/* ── Site health ── */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Site health</CardTitle>
          <CardDescription className="text-xs">
            Page loads in the last {data.range} days: how many got a server error (5xx, or 502/504 when the app could not
            be reached) and how long the app took to start answering. Loads from before this was recorded are left out.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-3 gap-3 text-center">
            <div>
              <p className={`text-2xl font-bold tabular-nums ${data.health.overall.errors > 0 ? 'text-destructive' : ''}`}>
                {errorRate(data.health.overall)}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Errors ({data.health.overall.errors.toLocaleString()} of {data.health.overall.views.toLocaleString()})
              </p>
            </div>
            <div>
              <p className="text-2xl font-bold tabular-nums">{formatMs(data.health.overall.p95Ms)}</p>
              <p className="text-xs text-muted-foreground mt-0.5">Slowest 5% wait (p95)</p>
            </div>
            <div>
              <p className={`text-2xl font-bold tabular-nums ${data.health.downCount > 0 ? 'text-destructive' : ''}`}>
                {data.health.downCount}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">Down now</p>
            </div>
          </div>

          {data.health.downNow.length > 0 && (
            <div>
              <p className="text-xs font-medium mb-1">
                Down now (not answering the health check)
                {data.health.downCount > data.health.downNow.length && `: the ${data.health.downNow.length} down longest`}
              </p>
              <ul className="divide-y">
                {data.health.downNow.map((project) => (
                  <li key={project.id} className="py-1.5 flex items-baseline justify-between gap-2 min-w-0">
                    <span className="text-xs truncate">
                      <button type="button" className="font-medium hover:underline" onClick={() => setDetailsFor(project)}>
                        {project.name}
                      </button>
                      {project.healthReason && <span className="text-muted-foreground"> · {project.healthReason}</span>}
                    </span>
                    <span className="text-[10px] text-muted-foreground shrink-0 tabular-nums">
                      since {formatDateTime(project.unhealthySince)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {data.health.sites.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <caption className="text-left font-medium pb-1">Worst sites: most errors, then slowest</caption>
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th scope="col" className="pb-1.5 pr-3 font-normal">Site</th>
                    <th scope="col" className="pb-1.5 pr-3 font-normal text-right">Page loads</th>
                    <th scope="col" className="pb-1.5 pr-3 font-normal text-right">Errors</th>
                    <th scope="col" className="pb-1.5 font-normal text-right">p95 wait</th>
                  </tr>
                </thead>
                <tbody>
                  {data.health.sites.map((site) => (
                    <tr key={site.id} className="border-b last:border-0">
                      <td className="py-1.5 pr-3">
                        <button type="button" className="font-medium text-left hover:underline" onClick={() => setDetailsFor(site)}>
                          {site.name}
                        </button>
                      </td>
                      <td className="py-1.5 pr-3 text-right tabular-nums">{site.views.toLocaleString()}</td>
                      <td className={`py-1.5 pr-3 text-right tabular-nums ${site.errors > 0 ? 'text-destructive' : 'text-muted-foreground'}`}>
                        {site.errors.toLocaleString()} ({errorRate(site)})
                      </td>
                      <td className="py-1.5 text-right tabular-nums">{formatMs(site.p95Ms)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ── Deploy + Traffic charts side by side ── */}
      <div className="grid sm:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm">Deploy frequency</CardTitle>
              <span className="text-xs text-muted-foreground">{data.deployments.thisWeek} this week</span>
            </div>
            <CardDescription className="text-xs">Deployments per day — last {data.range} days</CardDescription>
          </CardHeader>
          <CardContent>
            <DeployBarChart days={data.deployments.byDay} />
            <div className="flex items-center gap-3 mt-2 text-[10px] text-muted-foreground">
              <span className="flex items-center gap-1"><span className="inline-block w-2 h-2 rounded-sm bg-green-500" />All ok</span>
              <span className="flex items-center gap-1"><span className="inline-block w-2 h-2 rounded-sm bg-yellow-500" />Mixed</span>
              <span className="flex items-center gap-1"><span className="inline-block w-2 h-2 rounded-sm bg-destructive" />All failed</span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm">Proxy traffic</CardTitle>
              <span className="text-xs text-muted-foreground">{data.traffic.hitsThisWeek} this week</span>
            </div>
            <CardDescription className="text-xs">Requests via subdomain proxy — last {data.range} days</CardDescription>
          </CardHeader>
          <CardContent>
            <SimpleBarChart days={data.traffic.byDay} color="bg-blue-500" />
          </CardContent>
        </Card>
      </div>

      {/* ── New users + New projects charts ── */}
      <div className="grid sm:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm">New signups</CardTitle>
              <span className="text-xs text-muted-foreground">+{data.users.thisWeek} this week</span>
            </div>
            <CardDescription className="text-xs">User registrations — last {data.range} days</CardDescription>
          </CardHeader>
          <CardContent>
            <SimpleBarChart days={data.users.byDay} color="bg-violet-500" />
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm">New projects</CardTitle>
              <span className="text-xs text-muted-foreground">+{data.projects.thisWeek} this week</span>
            </div>
            <CardDescription className="text-xs">Projects created — last {data.range} days</CardDescription>
          </CardHeader>
          <CardContent>
            <SimpleBarChart days={data.projects.byDay} color="bg-orange-500" />
          </CardContent>
        </Card>
      </div>

      {/* ── Activation funnel ── */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="text-sm">Activation</CardTitle>
            <span className="text-xs text-muted-foreground">{data.activation.activeUsers.toLocaleString()} owners deployed in this range</span>
          </div>
          <CardDescription className="text-xs">
            How far the people who signed up in the last {data.range} days got, counted from their projects and deploys
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {data.activation.funnel.signedUp === 0 ? (
            <p className="text-xs text-muted-foreground">No signups in this range.</p>
          ) : (
            ([
              ['Signed up', data.activation.funnel.signedUp],
              ['Has a project', data.activation.funnel.createdProject],
              ['Went live', data.activation.funnel.wentLive],
              ['Site got visits', data.activation.funnel.gotTraffic],
            ] as const).map(([label, count]) => (
              <HorizBar
                key={label}
                label={label}
                count={count}
                max={data.activation.funnel.signedUp}
                color="bg-violet-500"
                text={`${count.toLocaleString()} · ${Math.round((count / data.activation.funnel.signedUp) * 100)}%`}
              />
            ))
          )}
        </CardContent>
      </Card>

      {/* ── Deployment health ── */}
      <div className="grid grid-cols-3 gap-3">
        <StatCard
          label="Succeeded"
          value={data.deployments.succeeded.toLocaleString()}
          icon={<TrendingUp className="h-3.5 w-3.5" />}
          accent="text-success"
        />
        <StatCard
          label="Failed"
          value={data.deployments.failed.toLocaleString()}
          icon={<Activity className="h-3.5 w-3.5" />}
          accent="text-destructive"
        />
        <StatCard
          label="Success rate"
          value={successPct}
          icon={<BarChart2 className="h-3.5 w-3.5" />}
        />
      </div>

      {/* ── Build times + Failure reasons ── */}
      <div className="grid sm:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Build time</CardTitle>
            <CardDescription className="text-xs">
              Successful builds in the last {data.range} days (rollbacks and uploads excluded)
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-3 gap-3 text-center">
              <div>
                <p className="text-2xl font-bold tabular-nums">{formatDuration(data.deployments.buildTimes.p50Seconds)}</p>
                <p className="text-xs text-muted-foreground mt-0.5">Median (p50)</p>
              </div>
              <div>
                <p className="text-2xl font-bold tabular-nums">{formatDuration(data.deployments.buildTimes.p95Seconds)}</p>
                <p className="text-xs text-muted-foreground mt-0.5">Slowest 5% (p95)</p>
              </div>
              <div>
                <p className="text-2xl font-bold tabular-nums">{data.deployments.buildTimes.count}</p>
                <p className="text-xs text-muted-foreground mt-0.5">Builds</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Where builds fail</CardTitle>
            <CardDescription className="text-xs">
              Failed deploys in the last {data.range} days by the step they stopped at. Projects shows why each
              one failed.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {data.deployments.failuresByStep.length === 0 ? (
              <p className="text-xs text-muted-foreground">No failed deploys in this range.</p>
            ) : (
              data.deployments.failuresByStep.map(({ step, count }) => (
                <HorizBar key={step ?? 'none'} label={step ?? 'Unknown'} count={count} max={maxStepFailures} color="bg-destructive" />
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* ── Build success by framework + Recent failures ── */}
      <div className="grid sm:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Build success by framework</CardTitle>
            <CardDescription className="text-xs">
              Finished deploys in the last {data.range} days. A low rate points at the template, not one student.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {data.deployments.outcomesByType.length === 0 ? (
              <p className="text-xs text-muted-foreground">No finished deploys in this range.</p>
            ) : (
              data.deployments.outcomesByType.map(({ type, succeeded, failed }) => {
                const total = succeeded + failed;
                return (
                  <HorizBar
                    key={type}
                    label={type}
                    count={succeeded}
                    max={total}
                    color="bg-green-500"
                    track="bg-destructive/30"
                    text={`${Math.round((succeeded / total) * 100)}% of ${total.toLocaleString()}`}
                  />
                );
              })
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Recent failures</CardTitle>
            <CardDescription className="text-xs">The last 10 failed deploys in this range and why they failed</CardDescription>
          </CardHeader>
          <CardContent>
            {data.deployments.recentFailures.length === 0 ? (
              <p className="text-xs text-muted-foreground">No failed deploys in this range.</p>
            ) : (
              <ul className="divide-y">
                {data.deployments.recentFailures.map((failure) => (
                  <li key={failure.id} className="py-2 min-w-0">
                    <div className="flex items-baseline justify-between gap-2">
                      <button
                        type="button"
                        className="text-xs font-medium text-left truncate hover:underline"
                        onClick={() => setDetailsFor(failure.project)}
                      >
                        {failure.project.name}
                      </button>
                      <span className="text-[10px] text-muted-foreground shrink-0 tabular-nums">{formatDateTime(failure.createdAt)}</span>
                    </div>
                    <p className="text-xs text-muted-foreground truncate" title={failure.failureReason ?? undefined}>
                      <span className="text-destructive">{failure.buildStep ?? 'Unknown step'}</span>
                      {failure.failureReason && <> · {failure.failureReason}</>}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {/* ── Top projects by traffic + Bandwidth today ── */}
      <div className="grid sm:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Top projects by traffic</CardTitle>
            <CardDescription className="text-xs">Proxy requests in the last {data.range} days</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {data.traffic.topProjects.length === 0 ? (
              <p className="text-xs text-muted-foreground">No traffic in this range.</p>
            ) : (
              data.traffic.topProjects.map((p, i) => (
                <HorizBar key={p.slug || i} label={p.name} count={p.hits} max={maxProjectHits} color="bg-blue-500" />
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Bandwidth today</CardTitle>
            <CardDescription className="text-xs">
              {bandwidth
                ? `Bytes each site sent since UTC midnight, against the ${formatBytes(bandwidth.capBytes)} daily cap`
                : 'Counted only while a daily bandwidth cap is set (SITE_BANDWIDTH_GB_PER_DAY)'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {!bandwidth ? (
              <p className="text-xs text-muted-foreground">The cap is off, so bandwidth is not counted.</p>
            ) : !bandwidth.sites ? (
              <p className="text-xs text-destructive">Could not read the counts from Redis.</p>
            ) : bandwidth.sites.length === 0 ? (
              <p className="text-xs text-muted-foreground">No bandwidth used yet today.</p>
            ) : (
              bandwidth.sites.map((site, i) => (
                <HorizBar
                  key={site.slug || i}
                  label={site.name}
                  count={site.bytes}
                  max={bandwidth.capBytes}
                  color={site.bytes >= BANDWIDTH_WARN_SHARE * bandwidth.capBytes ? 'bg-destructive' : 'bg-blue-500'}
                  text={`${formatBytes(site.bytes)} · ${Math.round((site.bytes / bandwidth.capBytes) * 100)}%`}
                />
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* ── Top referrers + Top pages ── */}
      <div className="grid sm:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Top referrers</CardTitle>
            <CardDescription className="text-xs">
              Where visits came from in the last {data.range} days, leaving out clicks within the same site
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {data.traffic.topReferrers.length === 0 ? (
              <p className="text-xs text-muted-foreground">No traffic in this range.</p>
            ) : (
              data.traffic.topReferrers.map((referrer) => (
                <HorizBar
                  key={referrer.host ?? '(direct)'}
                  label={referrer.host ?? 'Direct / none'}
                  count={referrer.count}
                  max={maxReferrer}
                  color="bg-teal-500"
                />
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Top pages</CardTitle>
            <CardDescription className="text-xs">Most requested paths across all sites in the last {data.range} days</CardDescription>
          </CardHeader>
          <CardContent>
            {data.traffic.topPages.length === 0 ? (
              <p className="text-xs text-muted-foreground">No traffic in this range.</p>
            ) : (
              <ul className="divide-y">
                {data.traffic.topPages.map((page) => (
                  <li key={`${page.slug}${page.path}`} className="flex items-center gap-3 py-1.5 min-w-0">
                    <span className="text-xs flex-1 truncate" title={`${page.name} ${page.path}`}>
                      <span className="font-medium">{page.name}</span>
                      <code className="ml-1.5 font-mono text-muted-foreground">{page.path}</code>
                    </span>
                    <span className="text-xs tabular-nums text-muted-foreground shrink-0">{page.count.toLocaleString()}</span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {/* ── Framework distribution + Device breakdown ── */}
      <div className="grid sm:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Framework distribution</CardTitle>
            <CardDescription className="text-xs">Projects by type across all users</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {data.projects.byType.length === 0 ? (
              <p className="text-xs text-muted-foreground">No projects yet.</p>
            ) : (
              data.projects.byType.map(({ type, count }) => (
                <HorizBar key={type} label={type} count={count} max={maxFrameworkCount} color="bg-primary" />
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Traffic by device</CardTitle>
            <CardDescription className="text-xs">
              Proxy requests in the last {Math.min(data.range, data.traffic.retentionDays)} days by device type
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {data.traffic.totalHits === 0 ? (
              <p className="text-xs text-muted-foreground">No traffic in this range.</p>
            ) : (
              (Object.entries(data.traffic.deviceBreakdown) as [keyof DeviceBreakdown, number][])
                .filter(([, count]) => count > 0)
                .sort(([, a], [, b]) => b - a)
                .map(([key, count]) => (
                  <HorizBar key={key} label={deviceLabels[key]} count={count} max={maxDevice} color="bg-blue-500" />
                ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* ── Showcase stats + Top tools ── */}
      <div className="grid sm:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Showcase</CardTitle>
            <CardDescription className="text-xs">Public Explore page stats</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-3 gap-3 text-center">
              <div>
                <p className="text-2xl font-bold tabular-nums">{data.showcase.total}</p>
                <p className="text-xs text-muted-foreground mt-0.5">Total</p>
              </div>
              <div>
                <p className="text-2xl font-bold tabular-nums">{data.showcase.published}</p>
                <p className="text-xs text-muted-foreground mt-0.5">Published</p>
              </div>
              <div>
                <p className="text-2xl font-bold tabular-nums">{data.showcase.totalViews.toLocaleString()}</p>
                <p className="text-xs text-muted-foreground mt-0.5">Total views</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Top tools by views</CardTitle>
            <CardDescription className="text-xs">Most visited showcase entries</CardDescription>
          </CardHeader>
          <CardContent>
            {data.showcase.topByViews.length === 0 ? (
              <p className="text-xs text-muted-foreground">No published tools yet.</p>
            ) : (
              <div className="space-y-2">
                {data.showcase.topByViews.map((tool, i) => (
                  <div key={tool.slug} className="flex items-center gap-3">
                    <span className="text-xs text-muted-foreground w-4 tabular-nums shrink-0">{i + 1}.</span>
                    <span className="text-xs font-medium flex-1 truncate">{tool.name}</span>
                    <span className="flex items-center gap-1 text-xs text-muted-foreground shrink-0">
                      <Eye className="h-3 w-3" />
                      {tool.viewCount.toLocaleString()}
                    </span>
                    <Link
                      href={`/explore/${tool.slug}`}
                      target="_blank"
                      className="text-muted-foreground hover:text-foreground transition-colors shrink-0"
                    >
                      <ExternalLink className="h-3 w-3" />
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <ProjectDetailsDrawer key={detailsFor?.id} project={detailsFor} onClose={() => setDetailsFor(null)} />
    </div>
  );
}
