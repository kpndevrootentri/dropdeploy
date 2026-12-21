'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Clock, MousePointerClick, Radio, ScrollText } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { StatCard } from '@/components/features/analytics-charts';
import { apiRequest, failureMessage } from '@/lib/api-request';
import { formatDuration } from '@/lib/utils';

export interface EngagementData {
  mode: 'off' | 'server' | 'full';
  scriptEnabled: boolean;
  siteUrl: string;
  days: number;
  liveVisitors: number;
  avgActiveMsPerView: number | null;
  engagementRate: number | null;
  avgScrollPct: number | null;
  topPages: { path: string; activeMs: number; samples: number }[];
  events: { name: string; count: number; sessions: number }[];
  goals: { goal: string; sessions: number; conversionRate: number | null }[];
}

const pct = (ratio: number | null) => (ratio === null ? '—' : `${Math.round(ratio * 100)}%`);

/**
 * What the page script measures: active time, scroll depth, events and goals. Paths and event names
 * come from visitors, so they are rendered as text only.
 */
export function EngagementSection({ projectId, days }: { projectId: string; days: number }): React.ReactElement {
  const [data, setData] = useState<EngagementData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [goalsText, setGoalsText] = useState('');
  const [saving, setSaving] = useState(false);
  // Bumped after goals are saved, to load their conversions.
  const [version, setVersion] = useState(0);
  // The goals box is filled from the server once; later loads must not overwrite what the owner is typing.
  const goalsLoaded = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    apiRequest<EngagementData>(`/api/projects/${projectId}/analytics/engagement?days=${days}`, { signal: controller.signal })
      .then((next) => {
        if (controller.signal.aborted) return;
        setData(next);
        if (!goalsLoaded.current) {
          goalsLoaded.current = true;
          setGoalsText(next.goals.map((g) => g.goal).join('\n'));
        }
        setError(null);
      })
      .catch((err) => { if (!controller.signal.aborted) setError(failureMessage(err)); });
    return () => controller.abort();
  }, [projectId, days, version]);

  const saveGoals = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setSaving(true);
    try {
      const goals = goalsText.split('\n').map((line) => line.trim()).filter(Boolean);
      const saved = await apiRequest<{ goals: string[] }>(`/api/projects/${projectId}/analytics/goals`, { method: 'PUT', body: { goals } });
      setGoalsText(saved.goals.join('\n'));
      toast.success('Goals saved');
      setVersion((v) => v + 1);
    } catch (err) {
      toast.error(failureMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-labelledby="engagement-heading" className="space-y-3">
      <h2 id="engagement-heading" className="text-lg font-semibold">Engagement</h2>
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      {data && (
        <>
          <p className="text-xs text-muted-foreground">
            Measured by the Entrify page script, added to static sites at deploy (see the docs to add it to other sites).{' '}
            <a href={`${data.siteUrl}/?entrify_ignore=1`} target="_blank" rel="noopener noreferrer" className="underline">
              Exclude my visits
            </a>{' '}
            opens the site; the script then stops sending from this browser there. Page loads are still counted by the server.
          </p>
          {data.mode !== 'full' && (
            <p className="text-sm text-muted-foreground" role="status">
              Analytics is not set to Full for this site, so the page script records nothing. Set Visitor analytics to
              Full in this project&apos;s Settings tab, then redeploy so the script is added.
            </p>
          )}
          {data.mode === 'full' && data.scriptEnabled && data.avgScrollPct === null && data.events.length === 0 && (
            <p className="text-sm text-muted-foreground" role="status">
              Nothing from the page script in this range. The script is added when the site deploys; redeploy to start measuring.
            </p>
          )}
          {!data.scriptEnabled && (
            <p className="text-sm text-muted-foreground" role="status">The page script is paused for every site by the platform admins.</p>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <StatCard label="Right now" value={data.liveVisitors.toLocaleString()} icon={<Radio className="h-3.5 w-3.5" />} sub="sessions in the last 5 minutes" />
            <StatCard label="Active time / view" value={data.avgActiveMsPerView === null ? '—' : formatDuration(data.avgActiveMsPerView)} icon={<Clock className="h-3.5 w-3.5" />} />
            <StatCard label="Engagement rate" value={pct(data.engagementRate)} icon={<MousePointerClick className="h-3.5 w-3.5" />}
              sub="sessions with 2+ views, 10 s active or an event" />
            <StatCard label="Scroll depth" value={data.avgScrollPct === null ? '—' : `${Math.round(data.avgScrollPct)}%`} icon={<ScrollText className="h-3.5 w-3.5" />} sub="average" />
          </div>

          <div className="grid sm:grid-cols-2 gap-3">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle as="h3" className="text-sm">Pages by active time</CardTitle>
                <CardDescription className="text-xs">Where visitors spend their time</CardDescription>
              </CardHeader>
              <CardContent>
                {data.topPages.length === 0 ? <p className="text-xs text-muted-foreground">Nothing in this range.</p> : (
                  <table className="w-full text-xs">
                    <thead className="text-muted-foreground"><tr><th scope="col" className="text-left font-normal">Page</th><th scope="col" className="text-right font-normal">Active time</th></tr></thead>
                    <tbody className="divide-y">
                      {data.topPages.map((p) => (
                        <tr key={p.path}>
                          <td className="py-1.5 pr-3 max-w-0 w-full truncate" title={p.path}>{p.path}</td>
                          <td className="py-1.5 text-right tabular-nums text-muted-foreground">{formatDuration(p.activeMs)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle as="h3" className="text-sm">Custom events</CardTitle>
                <CardDescription className="text-xs">Outbound links, downloads, data-entrify-event and entrify.track</CardDescription>
              </CardHeader>
              <CardContent>
                {data.events.length === 0 ? <p className="text-xs text-muted-foreground">Nothing in this range.</p> : (
                  <table className="w-full text-xs">
                    <thead className="text-muted-foreground">
                      <tr><th scope="col" className="text-left font-normal">Event</th><th scope="col" className="text-right font-normal">Count</th><th scope="col" className="text-right font-normal pl-3">Sessions</th></tr>
                    </thead>
                    <tbody className="divide-y">
                      {data.events.map((ev) => (
                        <tr key={ev.name}>
                          <td className="py-1.5 pr-3 max-w-0 w-full truncate" title={ev.name}>{ev.name}</td>
                          <td className="py-1.5 text-right tabular-nums">{ev.count.toLocaleString()}</td>
                          <td className="py-1.5 pl-3 text-right tabular-nums text-muted-foreground">{ev.sessions.toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle as="h3" className="text-sm">Goals</CardTitle>
              <CardDescription className="text-xs">Share of sessions that viewed a page (a path like /thanks) or sent an event (its name).</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {data.goals.length > 0 && (
                <ul className="space-y-1 text-xs">
                  {data.goals.map((g) => (
                    <li key={g.goal} className="flex justify-between gap-3">
                      <span className="truncate" title={g.goal}>{g.goal}</span>
                      <span className="tabular-nums shrink-0">{pct(g.conversionRate)} <span className="text-muted-foreground">({g.sessions.toLocaleString()})</span></span>
                    </li>
                  ))}
                </ul>
              )}
              <form onSubmit={saveGoals} className="space-y-2">
                <Label htmlFor="analytics-goals" className="text-xs">Goals, one per line (up to 10)</Label>
                <Textarea id="analytics-goals" rows={3} value={goalsText} onChange={(e) => setGoalsText(e.target.value)} placeholder={'/thanks\nSignup'} />
                <Button type="submit" size="sm" disabled={saving}>{saving ? 'Saving…' : 'Save goals'}</Button>
              </form>
            </CardContent>
          </Card>
        </>
      )}
    </section>
  );
}
