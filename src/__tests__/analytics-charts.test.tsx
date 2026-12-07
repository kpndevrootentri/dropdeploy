/**
 * @jest-environment jsdom
 */
import { render, screen, waitFor } from '@testing-library/react';
import { BarChart, countDayBars, deployDayBars } from '@/components/features/analytics-charts';
import { AnalyticsPanel } from '@/components/features/project/analytics-panel';

const names = (): string[] => screen.getAllByRole('img').map((el) => el.getAttribute('aria-label') ?? '');

describe('BarChart', () => {
  it('gives every deploy day, empty ones included, a label with its date and counts', () => {
    render(
      <BarChart
        bars={deployDayBars([
          { date: '2026-12-01', total: 3, succeeded: 2, failed: 1 },
          { date: '2026-12-02', total: 0, succeeded: 0, failed: 0 },
          { date: '2026-12-03', total: 1, succeeded: 1, failed: 0 },
        ])}
      />,
    );
    expect(names()).toEqual(['Dec 1: 3 deploys, 2 ok, 1 failed', 'Dec 2: 0 deploys', 'Dec 3: 1 deploy, 1 ok']);
  });

  it('labels count days with the noun and hides the axis dates from screen readers', () => {
    const days = Array.from({ length: 14 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, '0')}`, count: i === 6 ? 1 : 5 }));
    const { container } = render(<BarChart compact bars={countDayBars(days, 'bg-violet-500', 'signup')} />);
    expect(names()).toHaveLength(14);
    expect(names()[6]).toBe('Nov 7: 1 signup');
    expect(names()[0]).toBe('Nov 1: 5 signups');
    const axis = container.querySelector('[aria-hidden="true"]');
    // First, middle and last day only.
    expect(axis?.textContent).toBe('Nov 1Nov 7Nov 14');
  });

  it('scales bars to the largest value and draws a flat line for zero', () => {
    const { container } = render(<BarChart bars={countDayBars([
      { date: '2026-12-01', count: 10 },
      { date: '2026-12-02', count: 5 },
      { date: '2026-12-03', count: 0 },
    ], 'bg-blue-500', 'visit')} />);
    const heights = [...container.querySelectorAll<HTMLElement>('[role="img"] > div:first-child')].map((el) => el.style.height);
    expect(heights).toEqual(['100%', '50%', '2px']);
  });
});

describe('AnalyticsPanel charts', () => {
  it('labels each build bar with its date, duration and outcome', async () => {
    const data = {
      totalDeployments: 2,
      deploysThisWeek: 2,
      successRate: 0.5,
      avgBuildMs: 65_000,
      liveSinceMs: null,
      deploysByDay: [{ date: '2026-12-03', total: 2, succeeded: 1, failed: 1 }],
      recentBuildTimes: [
        { createdAt: new Date(2026, 11, 3, 14, 5).toISOString(), durationMs: 65_000, status: 'DEPLOYED' },
        { createdAt: new Date(2026, 11, 3, 15, 0).toISOString(), durationMs: 12_400, status: 'FAILED' },
      ],
      traffic: null,
    };
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true, data }) })) as unknown as typeof fetch;

    render(<AnalyticsPanel projectId="p1" />);
    await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(3));
    // Newer ICU puts a narrow no-break space before AM/PM.
    expect(names().map((n) => n.replace(/\s/g, ' '))).toEqual([
      'Dec 3: 2 deploys, 1 ok, 1 failed',
      'Dec 3, 2026, 2:05 PM: 1m 5s, Deployed',
      'Dec 3, 2026, 3:00 PM: 12s, Failed',
    ]);
  });
});
