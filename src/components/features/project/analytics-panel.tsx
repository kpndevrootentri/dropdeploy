'use client';

import { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { cn, formatDuration, formatLiveDuration, formatShortDate, formatStatus } from '@/lib/utils';
import { Activity, Loader2, Rocket, TrendingUp, Wifi, Zap } from 'lucide-react';
import type { AnalyticsData, TrafficData } from './types';

function StatCard({
  label,
  value,
  icon,
  sub,
}: {
  label: string;
  value: string | number;
  icon: React.ReactNode;
  sub?: string;
}): React.ReactElement {
  return (
    <Card>
      <CardContent className="pt-5 pb-4">
        <div className="flex items-center gap-2 text-muted-foreground mb-2">
          {icon}
          <p className="text-xs uppercase tracking-wide">{label}</p>
        </div>
        <p className="text-2xl font-bold">{value}</p>
        {sub && <p className="text-xs text-muted-foreground mt-0.5">{sub}</p>}
      </CardContent>
    </Card>
  );
}

function FrequencyChart({
  days,
}: {
  days: { date: string; total: number; succeeded: number; failed: number }[];
}): React.ReactElement {
  const maxCount = Math.max(...days.map((d) => d.total), 1);
  return (
    <div>
      <div className="flex items-end gap-0.5 sm:gap-1 h-20">
        {days.map((day) => {
          const heightPct = day.total > 0 ? Math.max((day.total / maxCount) * 100, 8) : 0;
          const barColor =
            day.total === 0
              ? ''
              : day.failed === 0
                ? 'bg-green-500'
                : day.succeeded === 0
                  ? 'bg-destructive'
                  : 'bg-yellow-500';
          return (
            <div key={day.date} className="flex-1 relative group flex flex-col justify-end h-full">
              {day.total > 0 ? (
                <div
                  className={cn('w-full rounded-t-sm transition-opacity group-hover:opacity-70', barColor)}
                  style={{ height: `${heightPct}%` }}
                />
              ) : (
                <div className="w-full bg-border rounded-sm" style={{ height: '2px' }} />
              )}
              {day.total > 0 && (
                <div className="absolute bottom-full mb-1.5 left-1/2 -translate-x-1/2 hidden group-hover:flex flex-col items-center z-10 bg-popover border rounded px-2 py-1 text-xs whitespace-nowrap shadow-sm pointer-events-none">
                  <span className="font-medium">{formatShortDate(day.date)}</span>
                  <span>{day.total} deploy{day.total !== 1 ? 's' : ''}</span>
                  {day.succeeded > 0 && <span className="text-success">{day.succeeded} ok</span>}
                  {day.failed > 0 && <span className="text-destructive">{day.failed} failed</span>}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex gap-0.5 sm:gap-1 mt-1">
        {days.map((day, i) => (
          <div key={day.date} className="flex-1 text-center">
            {(i === 0 || i === 6 || i === 13) && (
              <span className="text-xs text-muted-foreground">{formatShortDate(day.date)}</span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function BuildTimeChart({
  builds,
}: {
  builds: { createdAt: string; durationMs: number; status: string }[];
}): React.ReactElement {
  const maxMs = Math.max(...builds.map((b) => b.durationMs), 1);
  return (
    <div className="flex items-end gap-0.5 sm:gap-1 h-20">
      {builds.map((build, i) => {
        const heightPct = Math.max((build.durationMs / maxMs) * 100, 8);
        const isOk = build.status === 'DEPLOYED';
        return (
          <div key={i} className="flex-1 relative group flex flex-col justify-end h-full">
            <div
              className={cn(
                'w-full rounded-t-sm transition-opacity group-hover:opacity-70',
                isOk ? 'bg-green-500' : 'bg-destructive'
              )}
              style={{ height: `${heightPct}%` }}
            />
            <div className="absolute bottom-full mb-1.5 left-1/2 -translate-x-1/2 hidden group-hover:flex flex-col items-center z-10 bg-popover border rounded px-2 py-1 text-xs whitespace-nowrap shadow-sm pointer-events-none">
              <span className="font-medium">{formatDuration(build.durationMs)}</span>
              <span className={isOk ? 'text-success' : 'text-destructive'}>
                {formatStatus(build.status)}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function TrafficChart({ days }: { days: { date: string; count: number }[] }): React.ReactElement {
  const maxCount = Math.max(...days.map((d) => d.count), 1);
  return (
    <div>
      <div className="flex items-end gap-0.5 sm:gap-1 h-20">
        {days.map((day) => {
          const heightPct = day.count > 0 ? Math.max((day.count / maxCount) * 100, 8) : 0;
          return (
            <div key={day.date} className="flex-1 relative group flex flex-col justify-end h-full">
              {day.count > 0 ? (
                <div
                  className="w-full rounded-t-sm bg-blue-500 transition-opacity group-hover:opacity-70"
                  style={{ height: `${heightPct}%` }}
                />
              ) : (
                <div className="w-full bg-border rounded-sm" style={{ height: '2px' }} />
              )}
              {day.count > 0 && (
                <div className="absolute bottom-full mb-1.5 left-1/2 -translate-x-1/2 hidden group-hover:flex flex-col items-center z-10 bg-popover border rounded px-2 py-1 text-xs whitespace-nowrap shadow-sm pointer-events-none">
                  <span className="font-medium">{formatShortDate(day.date)}</span>
                  <span>{day.count} visit{day.count !== 1 ? 's' : ''}</span>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex gap-0.5 sm:gap-1 mt-1">
        {days.map((day, i) => (
          <div key={day.date} className="flex-1 text-center">
            {(i === 0 || i === 6 || i === 13) && (
              <span className="text-xs text-muted-foreground">{formatShortDate(day.date)}</span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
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
          <CardTitle className="text-base">Analytics</CardTitle>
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
          <CardTitle className="text-base">Deploy frequency</CardTitle>
          <CardDescription>Deployments per day over the last 14 days</CardDescription>
        </CardHeader>
        <CardContent>
          <FrequencyChart days={data.deploysByDay} />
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
            <CardTitle className="text-base">Build time trend</CardTitle>
            <CardDescription>
              Duration of the last {data.recentBuildTimes.length} finished build{data.recentBuildTimes.length !== 1 ? 's' : ''}, oldest to newest
            </CardDescription>
          </CardHeader>
          <CardContent>
            <BuildTimeChart builds={data.recentBuildTimes} />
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
            <CardTitle className="text-base">Build time trend</CardTitle>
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
              <CardTitle className="text-base">Traffic (14 days)</CardTitle>
              <CardDescription>Unique proxy requests per day to your deployed app</CardDescription>
            </CardHeader>
            <CardContent>
              {data.traffic.totalHits === 0 ? (
                <p className="text-sm text-muted-foreground py-4 text-center">
                  No traffic recorded yet — visits to your deployed app will appear here.
                </p>
              ) : (
                <TrafficChart days={data.traffic.hitsByDay} />
              )}
            </CardContent>
          </Card>

          {data.traffic.totalHits > 0 && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Device breakdown</CardTitle>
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
