import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { BarChart, countDayBars } from '@/components/features/analytics-charts';
import { BreakdownCard } from '@/components/features/project/breakdown-card';
import { CHANNELS } from '@/components/features/project/visitors-section';
import type { BreakdownItem } from '@/components/features/project/types';
import { formatBytes } from '@/lib/utils';

export interface PlatformVisitors {
  byDay: { date: string; visitors: number; sessions: number }[];
  /** Page views of every site in the range, bots included. */
  views: number;
  bots: number;
  botSites: { id: string; name: string; slug: string; count: number }[];
  countries: BreakdownItem[];
  channels: BreakdownItem[];
  pipeline: { rowsByDay: { date: string; count: number }[]; tableBytes: number; droppedSinceStart: number };
}

/** The admin analytics page's visitor cards: every site together, bots apart, and how the hit pipeline is doing. */
export function VisitorAnalyticsCards({ data, range }: { data: PlatformVisitors; range: number }): React.ReactElement {
  const visitors = data.byDay.reduce((sum, d) => sum + d.visitors, 0);
  const sessions = data.byDay.reduce((sum, d) => sum + d.sessions, 0);
  const botPct = data.views ? Math.round((data.bots / data.views) * 100) : null;
  // Keyed by slug, since two sites can share a name.
  const botSiteNames = Object.fromEntries(data.botSites.map((site) => [site.slug, site.name]));

  return (
    <div className="space-y-4">
      <div className="grid sm:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Visitors</CardTitle>
            <CardDescription className="text-xs">
              {visitors.toLocaleString()} visitors across all sites in the last {range} days (each site&apos;s daily visitors added up), bots left out
            </CardDescription>
          </CardHeader>
          <CardContent>
            <BarChart compact bars={countDayBars(data.byDay.map((d) => ({ date: d.date, count: d.visitors })), 'bg-violet-500', 'visitor')} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Sessions</CardTitle>
            <CardDescription className="text-xs">{sessions.toLocaleString()} sessions in the last {range} days (each day&apos;s sessions added up, so one that crosses midnight counts twice), bots left out</CardDescription>
          </CardHeader>
          <CardContent>
            <BarChart compact bars={countDayBars(data.byDay.map((d) => ({ date: d.date, count: d.sessions })), 'bg-violet-500', 'session')} />
          </CardContent>
        </Card>
      </div>

      <div className="grid sm:grid-cols-3 gap-4">
        <BreakdownCard
          title="Bot traffic"
          description={botPct === null
            ? 'No page views in this range'
            : `${botPct}% of page views were bots (${data.bots.toLocaleString()} of ${data.views.toLocaleString()}). Sites with the most:`}
          unit="Bot views"
          items={data.botSites.map((site) => ({ key: site.slug, count: site.count }))}
          labels={botSiteNames}
        />
        <BreakdownCard title="Countries" description="Top 15 by views, bots left out" unit="Views" items={data.countries} />
        <BreakdownCard title="Channels" description="Views by how the visitor arrived" unit="Views" items={data.channels} labels={CHANNELS} />
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Analytics pipeline</CardTitle>
          <CardDescription className="text-xs">
            Rows written per day over the last {data.pipeline.rowsByDay.length} days. The table takes {formatBytes(data.pipeline.tableBytes)} on
            disk; {data.pipeline.droppedSinceStart.toLocaleString()} hits dropped since the web process started.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <BarChart compact bars={countDayBars(data.pipeline.rowsByDay, 'bg-blue-500', 'row')} />
        </CardContent>
      </Card>
    </div>
  );
}
