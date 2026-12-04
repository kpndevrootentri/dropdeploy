'use client';

import { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { formatDateTime, formatDuration, formatLiveDuration, formatStatus } from '@/lib/utils';
import { BarChart, StatCard, countDayBars, deployDayBars, type ChartBar } from '@/components/features/analytics-charts';
import { Activity, Loader2, Rocket, TrendingUp, Wifi, Zap } from 'lucide-react';
import type { AnalyticsData, TrafficData } from './types';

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
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/projects/${projectId}/analytics`)
      .then((res) => res.json())
      .then((json: { success: boolean; data?: AnalyticsData; error?: { message: string } }) => {
        if (json.success && json.data) setData(json.data);
        else setError(json.error?.message ?? 'Failed to load analytics');
      })
      .catch(() => setError('Failed to load analytics'))
      .finally(() => setLoading(false));
  }, [projectId]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <Card>
        <CardHeader>
          <CardTitle as="h2" className="text-base">Analytics</CardTitle>
          <CardDescription>{error ?? 'Failed to load'}</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const successPct =
    data.successRate !== null ? `${Math.round(data.successRate * 100)}%` : '—';
  const avgBuild = data.avgBuildMs !== null ? formatDuration(data.avgBuildMs) : '—';

  return (
    <div className="space-y-6">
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
          <CardTitle as="h2" className="text-base">Deploy frequency</CardTitle>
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
            <CardTitle as="h2" className="text-base">Build time trend</CardTitle>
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
            <CardTitle as="h2" className="text-base">Build time trend</CardTitle>
            <CardDescription>No finished builds in the last 30 days.</CardDescription>
          </CardHeader>
        </Card>
      )}

      {/* Traffic */}
      {data.traffic ? (
        <>
          <div className="grid grid-cols-2 gap-3">
            <StatCard
              label="Total visits"
              value={data.traffic.totalHits.toLocaleString()}
              icon={<Wifi className="h-3.5 w-3.5" />}
              sub={`via proxy (last ${data.traffic.retentionDays} days)`}
            />
            <StatCard
              label="This week"
              value={data.traffic.hitsThisWeek.toLocaleString()}
              icon={<Activity className="h-3.5 w-3.5" />}
            />
          </div>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle as="h2" className="text-base">Traffic (14 days)</CardTitle>
              <CardDescription>Unique proxy requests per day to your deployed app</CardDescription>
            </CardHeader>
            <CardContent>
              {data.traffic.totalHits === 0 ? (
                <p className="text-sm text-muted-foreground py-4 text-center">
                  No traffic recorded yet — visits to your deployed app will appear here.
                </p>
              ) : (
                <BarChart bars={countDayBars(data.traffic.hitsByDay, 'bg-blue-500', 'visit')} />
              )}
            </CardContent>
          </Card>

          {data.traffic.totalHits > 0 && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle as="h2" className="text-base">Device breakdown</CardTitle>
                <CardDescription>Visitor devices over the last {data.traffic.retentionDays} days</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="space-y-2">
                  {(
                    [
                      { key: 'desktop', label: 'Desktop' },
                      { key: 'mobile', label: 'Mobile' },
                      { key: 'bot', label: 'Bot / Crawler' },
                      { key: 'unknown', label: 'Unknown' },
                    ] as { key: keyof TrafficData['deviceBreakdown']; label: string }[]
                  ).map(({ key, label }) => {
                    const count = data.traffic!.deviceBreakdown[key];
                    const pct = data.traffic!.totalHits > 0
                      ? Math.round((count / data.traffic!.totalHits) * 100)
                      : 0;
                    if (count === 0) return null;
                    return (
                      <div key={key} className="flex items-center gap-3">
                        <span className="text-xs text-muted-foreground w-24 shrink-0">{label}</span>
                        <div className="flex-1 h-2 rounded-full bg-muted overflow-hidden">
                          <div
                            className="h-full rounded-full bg-blue-500"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span className="text-xs tabular-nums text-muted-foreground w-12 text-right">
                          {pct}% ({count.toLocaleString()})
                        </span>
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          )}
        </>
      ) : null}
    </div>
  );
}
