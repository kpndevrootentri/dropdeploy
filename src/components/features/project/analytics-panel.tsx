'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { formatDateTime, formatDuration, formatLiveDuration, formatStatus } from '@/lib/utils';
import { apiRequest, failureMessage } from '@/lib/api-request';
import { BarChart, StatCard, deployDayBars, type ChartBar } from '@/components/features/analytics-charts';
import { Activity, Loader2, Rocket, TrendingUp, Zap } from 'lucide-react';
import type { AnalyticsData } from './types';
import { VisitorsSection } from './visitors-section';
import { ExportCsvButton } from './export-csv-button';
import { EngagementSection } from './engagement-section';

function buildTimeBars(builds: AnalyticsData['recentBuildTimes']): ChartBar[] {
  return builds.map((build, i) => {
    const isOk = build.status === 'DEPLOYED';
    return {
      key: String(i),
      value: build.durationMs,
      color: isOk ? 'bg-green-500' : 'bg-destructive',
      label: `${formatDateTime(build.createdAt)}: ${formatDuration(build.durationMs)}, ${formatStatus(build.status)}`,
      tooltip: (
        <>
          <span className="font-medium">{formatDuration(build.durationMs)}</span>
          <span className={isOk ? 'text-success' : 'text-destructive'}>{formatStatus(build.status)}</span>
        </>
      ),
    };
  });
}

export function AnalyticsPanel({ projectId }: { projectId: string }): React.ReactElement {
  const [days, setDays] = useState(7);
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    apiRequest<AnalyticsData>(`/api/projects/${projectId}/analytics?days=${days}`, { signal: controller.signal, fallback: 'Failed to load analytics' })
      .then((next) => { if (!controller.signal.aborted) { setData(next); setError(null); } })
      .catch((err) => { if (!controller.signal.aborted) setError(failureMessage(err)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [projectId, days, attempt]);

  const retry = () => { setLoading(true); setAttempt((n) => n + 1); };
  const retryButton = <Button variant="outline" size="sm" onClick={retry} disabled={loading}>Retry</Button>;

  // A range change keeps the last data on screen while the next loads.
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
          <CardTitle as="h2" className="text-base">Analytics</CardTitle>
          <CardDescription>{error ?? 'Failed to load'}</CardDescription>
        </CardHeader>
        <CardContent>{retryButton}</CardContent>
      </Card>
    );
  }

  const successPct =
    data.successRate !== null ? `${Math.round(data.successRate * 100)}%` : '—';
  const avgBuild = data.avgBuildMs !== null ? formatDuration(data.avgBuildMs) : '—';

  return (
    <div className="space-y-8">
      <section aria-labelledby="visitors-heading" className="space-y-3">
        <div className="flex items-center justify-between gap-4">
          <h2 id="visitors-heading" className="text-lg font-semibold">Visitors</h2>
          <ExportCsvButton projectId={projectId} days={days} />
        </div>
        {error && (
          <div className="flex items-center gap-3">
            <p className="text-sm text-destructive" role="alert">{error}</p>
            {retryButton}
          </div>
        )}
        <VisitorsSection data={data.visitors} days={days} loading={loading}
          onDaysChange={(next) => { if (next === days) return; setLoading(true); setDays(next); }} />
      </section>

      <EngagementSection projectId={projectId} days={days} />

      <section aria-labelledby="deploys-heading" className="space-y-6">
        <h2 id="deploys-heading" className="text-lg font-semibold">Deploys</h2>
        {/* Summary stats */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <StatCard
            label="Total deploys"
            value={data.totalDeployments}
            icon={<Rocket className="h-3.5 w-3.5" />}
          />
          <StatCard
            label="This week"
            value={data.deploysThisWeek}
            icon={<Activity className="h-3.5 w-3.5" />}
          />
          <StatCard
            label="Success rate"
            value={successPct}
            icon={<TrendingUp className="h-3.5 w-3.5" />}
            sub={data.successRate !== null ? `${Math.round(data.successRate * 100)}% of finished builds` : undefined}
          />
          <StatCard
            label="Avg build"
            value={avgBuild}
            icon={<Zap className="h-3.5 w-3.5" />}
            sub="for successful deploys"
          />
        </div>

        {/* Live since */}
        {data.liveSinceMs !== null && (
          <Card>
            <CardContent className="pt-5 pb-4">
              <div className="flex items-center gap-3">
                <div className="h-2.5 w-2.5 rounded-full bg-green-500 shrink-0 animate-pulse" />
                <div>
                  <p className="text-sm font-medium">Live for {formatLiveDuration(data.liveSinceMs)}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Last successful deployment completed {formatLiveDuration(data.liveSinceMs)} ago
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Deploy frequency */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle as="h3" className="text-base">Deploy frequency</CardTitle>
            <CardDescription>Deployments per day over the last 14 days</CardDescription>
          </CardHeader>
          <CardContent>
            <BarChart bars={deployDayBars(data.deploysByDay)} />
            <div className="flex items-center gap-4 mt-3 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <span className="inline-block w-2.5 h-2.5 rounded-sm bg-green-500" />
                All succeeded
              </span>
              <span className="flex items-center gap-1.5">
                <span className="inline-block w-2.5 h-2.5 rounded-sm bg-yellow-500" />
                Mixed
              </span>
              <span className="flex items-center gap-1.5">
                <span className="inline-block w-2.5 h-2.5 rounded-sm bg-destructive" />
                All failed
              </span>
            </div>
          </CardContent>
        </Card>

        {/* Build time trend */}
        {data.recentBuildTimes.length > 0 ? (
          <Card>
            <CardHeader className="pb-3">
              <CardTitle as="h3" className="text-base">Build time trend</CardTitle>
              <CardDescription>
                Duration of the last {data.recentBuildTimes.length} finished build{data.recentBuildTimes.length !== 1 ? 's' : ''}, oldest to newest
              </CardDescription>
            </CardHeader>
            <CardContent>
              <BarChart bars={buildTimeBars(data.recentBuildTimes)} />
              <div className="flex items-center gap-4 mt-3 text-xs text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <span className="inline-block w-2.5 h-2.5 rounded-sm bg-green-500" />
                  Succeeded
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="inline-block w-2.5 h-2.5 rounded-sm bg-destructive" />
                  Failed
                </span>
              </div>
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardHeader>
              <CardTitle as="h3" className="text-base">Build time trend</CardTitle>
              <CardDescription>No finished builds in the last 30 days.</CardDescription>
            </CardHeader>
          </Card>
        )}
      </section>
    </div>
  );
}
