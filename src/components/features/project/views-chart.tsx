import { BarChart, countDayBars } from '@/components/features/analytics-charts';

// UTC, like the chart's days.
const utcTime = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;
const deployCount = (n: number) => `${n} deploy${n === 1 ? '' : 's'}`;

/** Views per day with a marker on each day a deploy went live; the deploys are also listed, for screen readers and exact times. */
export function ViewsChart({ viewsByDay, deploys }: {
  viewsByDay: { date: string; count: number }[];
  /** Times successful deploys completed, oldest first. */
  deploys: string[];
}): React.ReactElement {
  const deploysOn = new Map<string, number>();
  for (const time of deploys) deploysOn.set(time.slice(0, 10), (deploysOn.get(time.slice(0, 10)) ?? 0) + 1);
  const bars = countDayBars(viewsByDay, 'bg-blue-500', 'view').map((bar) => {
    const n = deploysOn.get(bar.key);
    if (!n) return bar;
    return {
      ...bar,
      marker: true,
      label: `${bar.label}, ${deployCount(n)}`,
      tooltip: <>{bar.tooltip}<span className="text-amber-600">{deployCount(n)}</span></>,
    };
  });
  return (
    <div>
      <BarChart bars={bars} />
      {deploys.length > 0 && (
        <details className="mt-3 text-xs text-muted-foreground">
          <summary className="cursor-pointer">
            <span aria-hidden="true" className="inline-block h-3 mr-1.5 align-middle border-l-2 border-dashed border-amber-500" />
            {deployCount(deploys.length)} in this range
          </summary>
          <ul className="mt-1 space-y-0.5 pl-4">
            {deploys.map((time) => <li key={time}><time dateTime={time}>{utcTime(time)}</time></li>)}
          </ul>
        </details>
      )}
    </div>
  );
}
