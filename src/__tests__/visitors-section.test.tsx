/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { VisitorsSection } from '@/components/features/project/visitors-section';
import type { VisitorsData } from '@/components/features/project/types';

const data = (extra: Partial<VisitorsData> = {}): VisitorsData => ({
  mode: 'full', days: 7, retentionDays: 90,
  summary: { visitors: 12, views: 30, sessions: 15, pagesPerSession: 2, bounceRate: 0.4 },
  previous: { visitors: 6, views: 30, sessions: 15, pagesPerSession: 1.5, bounceRate: 0.5 },
  viewsByDay: [{ date: '2026-12-02', count: 10 }, { date: '2026-12-03', count: 20 }],
  breakdowns: {
    pages: [{ key: '/<img src=x onerror=alert(1)>', count: 3 }],
    referrers: [{ key: 'news.example', count: 2 }, { key: 'javascript:alert(1)', count: 1 }],
    channels: [{ key: 'search', count: 4 }],
    devices: [{ key: null, count: 1 }],
  },
  health: { views: 40, errors: 1, errorRate: 0.025, p95Ms: 812.4 },
  ...extra,
});

it('shows the stats with their change, and visitor strings as plain text', () => {
  const { container } = render(<VisitorsSection data={data()} days={7} onDaysChange={jest.fn()} loading={false} />);
  expect(screen.getByText('12')).toBeTruthy();
  expect(screen.getByText(/more than the 7 days before/)).toBeTruthy();
  expect(screen.getByText('was 50%')).toBeTruthy();
  expect(screen.getByText('/<img src=x onerror=alert(1)>')).toBeTruthy();
  expect(container.querySelector('img')).toBeNull();
  expect(screen.getByText('Search')).toBeTruthy();
  expect(screen.getAllByText('Unknown').length).toBeGreaterThan(0);
  expect(screen.getByText('2.5%')).toBeTruthy();
  expect(screen.getByText('812 ms')).toBeTruthy();
});

it('links http(s) referrers without passing on the referrer, and nothing else', () => {
  render(<VisitorsSection data={data()} days={7} onDaysChange={jest.fn()} loading={false} />);
  const link = screen.getByRole('link', { name: 'news.example' });
  expect(link.getAttribute('href')).toBe('https://news.example/');
  expect(link.getAttribute('rel')).toBe('noopener noreferrer nofollow');
  expect(screen.queryByRole('link', { name: 'javascript:alert(1)' })).toBeNull();
  expect(screen.getByText('javascript:alert(1)')).toBeTruthy();
});

it('switches range, and says when analytics is off or the range was capped', () => {
  const onDaysChange = jest.fn();
  render(<VisitorsSection data={data({ mode: 'off', days: 20, retentionDays: 20, previous: null })} days={30} onDaysChange={onDaysChange} loading={false} />);
  expect(screen.getByRole('button', { name: '30d' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: '1d' }));
  expect(onDaysChange).toHaveBeenCalledWith(1);
  expect(screen.getByText(/Analytics is off for this site/)).toBeTruthy();
  expect(screen.getByText(/kept for 20 days, so this shows 20/)).toBeTruthy();
});

it('says the range was capped only once it has loaded, and only when retention capped it', () => {
  const props = { onDaysChange: jest.fn(), days: 30 };
  const { rerender } = render(<VisitorsSection {...props} data={data({ days: 20, retentionDays: 20 })} loading />);
  expect(screen.queryByText(/Visits are kept for/)).toBeNull();
  // The 7-day data still on screen after a failed 30-day load was not capped.
  rerender(<VisitorsSection {...props} data={data({ days: 7, retentionDays: 90 })} loading={false} />);
  expect(screen.queryByText(/Visits are kept for/)).toBeNull();
});
