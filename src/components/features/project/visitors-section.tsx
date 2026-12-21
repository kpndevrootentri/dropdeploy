'use client';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Change, StatCard } from '@/components/features/analytics-charts';
import { Activity, Eye, Layers, Loader2, LogOut, Users } from 'lucide-react';
import { BreakdownCard } from './breakdown-card';
import { ViewsChart } from './views-chart';
import type { VisitorsData } from './types';

export const VISITOR_RANGES = [1, 7, 30, 90] as const;

export const CHANNELS: Record<string, string> = {
  direct: 'Direct', search: 'Search', social: 'Social', referral: 'Referral', campaign: 'Campaign',
};
const DEVICES: Record<string, string> = { desktop: 'Desktop', mobile: 'Mobile', unknown: 'Unknown', '': 'Unknown' };

const pct = (ratio: number | null) => (ratio === null ? '—' : `${Math.round(ratio * 100)}%`);
const perSession = (ratio: number | null) => (ratio === null ? '—' : ratio.toFixed(1));

export function VisitorsSection({ data, days, onDaysChange, loading }: {
  data: VisitorsData;
  days: number;
  onDaysChange: (days: number) => void;
  loading: boolean;
}): React.ReactElement {
  const { summary, previous, breakdowns: b, health } = data;
  const range = data.days === 1 ? 'today (UTC)' : `the last ${data.days} days (UTC)`;
  const was = (text: string) => (previous ? `was ${text}` : undefined);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          Page views by people, not bots, in {range}
          {previous && <>, with the change from the {data.days === 1 ? 'same time yesterday' : `${data.days} days before`}</>}.
        </p>
        <div className="flex items-center gap-2">
          {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-label="Loading" />}
          <div role="group" aria-label="Date range" className="inline-flex rounded-md border p-0.5">
            {[...VISITOR_RANGES, ...data.historyRanges].map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={days === r}
                onClick={() => onDaysChange(r)}
                className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors ${
                  days === r ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {r}d
              </button>
            ))}
          </div>
        </div>
      </div>

      {data.mode === 'off' && (
        <p className="text-sm text-muted-foreground" role="status">
          Analytics is off for this site, so new visits are not recorded. Turn it on under Settings.
        </p>
      )}
      {/* Only once this range has loaded: while loading, data is the previous range's. */}
      {!loading && data.days < days && data.days === data.retentionDays && (
        <p className="text-xs text-muted-foreground">Visits are kept for {data.retentionDays} days, so this shows {data.days}.</p>
      )}
      {data.days > data.retentionDays && (
        <p className="text-xs text-muted-foreground">Daily totals cover the whole range; the lists and site health cover the last {data.retentionDays} days.</p>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <StatCard label="Visitors" value={summary.visitors.toLocaleString()} icon={<Users className="h-3.5 w-3.5" />}
          sub={<Change current={summary.visitors} previous={previous?.visitors ?? null} range={data.days} />} />
        <StatCard label="Views" value={summary.views.toLocaleString()} icon={<Eye className="h-3.5 w-3.5" />}
          sub={<Change current={summary.views} previous={previous?.views ?? null} range={data.days} />} />
        <StatCard label="Sessions" value={summary.sessions.toLocaleString()} icon={<Activity className="h-3.5 w-3.5" />}
          sub={<Change current={summary.sessions} previous={previous?.sessions ?? null} range={data.days} />} />
        <StatCard label="Pages / session" value={perSession(summary.pagesPerSession)} icon={<Layers className="h-3.5 w-3.5" />}
          sub={was(perSession(previous?.pagesPerSession ?? null))} />
        <StatCard label="Bounce rate" value={pct(summary.bounceRate)} icon={<LogOut className="h-3.5 w-3.5" />}
          sub={was(pct(previous?.bounceRate ?? null))} />
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle as="h3" className="text-base">Views</CardTitle>
          <CardDescription>Page views per day</CardDescription>
        </CardHeader>
        <CardContent>
          {summary.views === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">No visits in this range yet.</p>
          ) : (
            <ViewsChart viewsByDay={data.viewsByDay} deploys={data.deploys} />
          )}
        </CardContent>
      </Card>

      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
        <BreakdownCard title="Pages" description="Most viewed" unit="Views" items={b.pages} />
        <BreakdownCard title="Entry pages" description="Where sessions started" unit="Sessions" items={b.entryPages} />
        <BreakdownCard title="Exit pages" description="Where sessions ended" unit="Sessions" items={b.exitPages} />
        <BreakdownCard title="Channels" description="How sessions arrived" unit="Sessions" items={b.channels} labels={CHANNELS} />
        <BreakdownCard title="Referrers" description="Sites that sent sessions" unit="Sessions" items={b.referrers} links />
        <BreakdownCard title="Campaigns" description="utm_campaign of sessions" unit="Sessions" items={b.campaigns} />
        <BreakdownCard title="Countries" description="Views by country" unit="Views" items={b.countries} />
        <BreakdownCard title="Devices" description="Views by device" unit="Views" items={b.devices} labels={DEVICES} />
        <BreakdownCard title="Browsers" description="Views by browser" unit="Views" items={b.browsers} />
        <BreakdownCard title="Operating systems" description="Views by OS" unit="Views" items={b.os} />
        <BreakdownCard title="Not found" description="Pages that answered 404" unit="Views" items={b.notFound} />
        <Card>
          <CardHeader className="pb-2">
            <CardTitle as="h3" className="text-sm">Site health</CardTitle>
            <CardDescription className="text-xs">Every page load, bots included</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1 text-xs">
            <p>Server errors: <span className="tabular-nums font-medium">{health.errorRate === null ? '—' : `${(health.errorRate * 100).toFixed(1)}%`}</span>
              <span className="text-muted-foreground"> ({health.errors.toLocaleString()} of {health.views.toLocaleString()})</span></p>
            <p>95% of pages started within: <span className="tabular-nums font-medium">
              {health.p95Ms === null ? '—' : `${Math.round(health.p95Ms).toLocaleString()} ms`}</span></p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
