/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BarChart, Change, countDayBars, deployDayBars } from '@/components/features/analytics-charts';
import { AnalyticsPanel } from '@/components/features/project/analytics-panel';

// The engagement section loads its own data; these tests count the panel's requests only.
jest.mock('@/components/features/project/engagement-section', () => ({ EngagementSection: () => null }));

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

  it('drops the gaps between bars past 90 bars, so a year still has room for every day', () => {
    const days = (n: number) => Array.from({ length: n }, (_, i) => ({ date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), count: 1 }));
    const { container, rerender } = render(<BarChart bars={countDayBars(days(90), 'bg-blue-500', 'view')} />);
    expect(container.firstElementChild?.firstElementChild?.className).toContain('gap-');
    rerender(<BarChart bars={countDayBars(days(365), 'bg-blue-500', 'view')} />);
    expect(container.firstElementChild?.firstElementChild?.className).not.toContain('gap-');
    expect(names()).toHaveLength(365);
  });
});

describe('Change', () => {
  it('compares a 1-day range with the day before', () => {
    const { container, rerender } = render(<Change current={3} previous={2} range={1} />);
    expect(container.textContent).toContain('more than the day before');
    rerender(<Change current={1} previous={2} range={7} />);
    expect(container.textContent).toContain('fewer than the 7 days before');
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
      visitors: {
        mode: 'full', days: 7, retentionDays: 90, historyRanges: [], deploys: [],
        summary: { visitors: 0, views: 0, sessions: 0, pagesPerSession: null, bounceRate: null },
        previous: null, viewsByDay: [], breakdowns: {}, health: { views: 0, errors: 0, errorRate: null, p95Ms: null },
      },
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

  it('ignores a click on the range already shown, and retries a failed load', async () => {
    const visitors = {
      mode: 'full', days: 7, retentionDays: 90, historyRanges: [], deploys: [],
      summary: { visitors: 0, views: 0, sessions: 0, pagesPerSession: null, bounceRate: null },
      previous: null, viewsByDay: [], breakdowns: {}, health: { views: 0, errors: 0, errorRate: null, p95Ms: null },
    };
    const data = { totalDeployments: 0, deploysThisWeek: 0, successRate: null, avgBuildMs: null, liveSinceMs: null, deploysByDay: [], recentBuildTimes: [], visitors };
    const ok = { ok: true, status: 200, json: async () => ({ success: true, data }) };
    const failed = { ok: false, status: 500, json: async () => ({ success: false, error: 'Database is down' }) };
    const fetchMock = jest.fn().mockResolvedValueOnce(ok).mockResolvedValueOnce(failed).mockResolvedValue(ok);
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AnalyticsPanel projectId="p1" />);
    await screen.findByRole('button', { name: '7d' });
    fireEvent.click(screen.getByRole('button', { name: '7d' }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText('Loading')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '30d' }));
    await screen.findByRole('alert');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })); });
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[2][0])).toContain('days=30');
  });
});
