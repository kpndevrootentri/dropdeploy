import { Card, CardContent } from '@/components/ui/card';
import { cn, formatShortDate } from '@/lib/utils';

/** A headline number with an icon, a label and an optional line under it. */
export function StatCard({
  label, value, sub, icon, accent,
}: {
  label: string;
  value: string | number;
  sub?: React.ReactNode;
  icon: React.ReactNode;
  /** Text colour for the icon and label; muted when unset. */
  accent?: string;
}): React.ReactElement {
  return (
    <Card>
      <CardContent className="pt-5 pb-4">
        <div className={cn('flex items-center gap-2 mb-2', accent ?? 'text-muted-foreground')}>
          {icon}
          <p className="text-xs uppercase tracking-wide">{label}</p>
        </div>
        <p className="text-2xl font-bold tabular-nums">{value}</p>
        {sub && <p className="text-xs text-muted-foreground mt-0.5">{sub}</p>}
      </CardContent>
    </Card>
  );
}

export interface ChartBar {
  key: string;
  value: number;
  /** Background class for the bar, e.g. 'bg-blue-500'. */
  color: string;
  /** What a screen reader hears for this bar: its date and value. */
  label: string;
  /** The lines of the hover card; a zero bar has none. */
  tooltip: React.ReactNode;
  /** Text under the bar; only the first, middle and last are drawn. */
  axisLabel?: string;
  /** Draws a dashed line through the bar's column, e.g. a deploy that day; say so in `label` too. */
  marker?: boolean;
}

/** Label the first, middle and last bar, whatever the range. */
function showsAxisLabel(i: number, n: number): boolean {
  return i === 0 || i === Math.floor((n - 1) / 2) || i === n - 1;
}

/** Vertical bars scaled to the largest value; `compact` is the shorter, tighter admin look. */
export function BarChart({ bars, compact = false }: { bars: ChartBar[]; compact?: boolean }): React.ReactElement {
  const max = Math.max(...bars.map((bar) => bar.value), 1);
  // Past 90 bars (180d, 365d) fixed gaps would leave the bars no width.
  const gap = bars.length > 90 ? '' : compact ? 'gap-px sm:gap-0.5' : 'gap-0.5 sm:gap-1';
  return (
    <div>
      <div className={cn('flex items-end', gap, compact ? 'h-16' : 'h-20')}>
        {bars.map((bar) => (
          <div key={bar.key} role="img" aria-label={bar.label} className="flex-1 relative group flex flex-col justify-end h-full">
            {bar.value > 0 ? (
              <div
                className={cn('w-full rounded-t-sm transition-opacity group-hover:opacity-70', bar.color)}
                style={{ height: `${Math.max((bar.value / max) * 100, 8)}%` }}
              />
            ) : (
              <div className="w-full bg-border rounded-sm" style={{ height: '2px' }} />
            )}
            {bar.marker && <div aria-hidden="true" className="absolute inset-y-0 left-1/2 border-l-2 border-dashed border-amber-500 pointer-events-none" />}
            {bar.value > 0 && (
              <div
                className={cn(
                  'absolute bottom-full left-1/2 -translate-x-1/2 hidden group-hover:flex flex-col items-center z-10 bg-popover border rounded px-2 py-1 text-xs whitespace-nowrap shadow-sm pointer-events-none',
                  compact ? 'mb-1' : 'mb-1.5',
                )}
              >
                {bar.tooltip}
              </div>
            )}
          </div>
        ))}
      </div>
      {bars.some((bar) => bar.axisLabel) && (
        // Each bar's label already carries its date.
        <div aria-hidden="true" className={cn('flex', gap, compact ? 'mt-0.5' : 'mt-1')}>
          {bars.map((bar, i) => (
            <div key={bar.key} className="flex-1 text-center">
              {showsAxisLabel(i, bars.length) && (
                <span className={cn('text-muted-foreground', compact ? 'text-[10px]' : 'text-xs')}>{bar.axisLabel}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** One bar per day for a single count, e.g. visits or signups. */
export function countDayBars(days: { date: string; count: number }[], color: string, noun: string): ChartBar[] {
  return days.map((day) => {
    const date = formatShortDate(day.date);
    return {
      key: day.date,
      value: day.count,
      color,
      label: `${date}: ${plural(day.count, noun)}`,
      axisLabel: date,
      tooltip: (
        <>
          <span className="font-medium">{date}</span>
          <span>{plural(day.count, noun)}</span>
        </>
      ),
    };
  });
}

/** One bar per day of deploys: green when none failed, red when none succeeded, yellow when mixed. */
export function deployDayBars(days: { date: string; total: number; succeeded: number; failed: number }[]): ChartBar[] {
  return days.map((day) => {
    const date = formatShortDate(day.date);
    const parts = [plural(day.total, 'deploy')];
    if (day.succeeded > 0) parts.push(`${day.succeeded} ok`);
    if (day.failed > 0) parts.push(`${day.failed} failed`);
    return {
      key: day.date,
      value: day.total,
      color: day.failed === 0 ? 'bg-green-500' : day.succeeded === 0 ? 'bg-destructive' : 'bg-yellow-500',
      label: `${date}: ${parts.join(', ')}`,
      axisLabel: date,
      tooltip: (
        <>
          <span className="font-medium">{date}</span>
          <span>{parts[0]}</span>
          {day.succeeded > 0 && <span className="text-success">{day.succeeded} ok</span>}
          {day.failed > 0 && <span className="text-destructive">{day.failed} failed</span>}
        </>
      ),
    };
  });
}

/** This range's count against the one before it; nothing when there is no earlier range to compare. */
export function Change({ current, previous, range }: { current: number; previous: number | null; range: number }): React.ReactElement | null {
  if (previous === null || (previous === 0 && current === 0)) return null;
  if (previous === 0) return <span className="text-green-600">up from 0</span>;
  const pct = Math.round(((current - previous) / previous) * 100);
  if (pct === 0) return <span>same as the {range}d before</span>;
  return (
    <span className={pct > 0 ? 'text-green-600' : 'text-destructive'}>
      <span aria-hidden="true">{pct > 0 ? '▲' : '▼'}</span> {Math.abs(pct)}%
      <span className="sr-only"> {pct > 0 ? 'more' : 'fewer'} than {range === 1 ? 'the day before' : `the ${range} days before`}</span>
    </span>
  );
}
