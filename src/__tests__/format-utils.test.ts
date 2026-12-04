import { formatDate, formatDateTime, formatDuration, formatRelative, formatStatus } from '@/lib/utils';

// Newer ICU puts a narrow no-break space before AM/PM.
const plain = (s: string): string => s.replace(/\s/g, ' ');

describe('formatDate', () => {
  it('reads the same for an ISO string and a Date', () => {
    expect(formatDate(new Date(2026, 11, 3, 14, 5))).toBe('Dec 3, 2026');
    expect(formatDate(new Date(2026, 0, 9).toISOString())).toBe('Jan 9, 2026');
  });
});

describe('formatDateTime', () => {
  it('adds the time to the date', () => {
    expect(plain(formatDateTime(new Date(2026, 11, 3, 14, 5)))).toBe('Dec 3, 2026, 2:05 PM');
    expect(plain(formatDateTime(new Date(2026, 11, 3, 0, 30).toISOString()))).toBe('Dec 3, 2026, 12:30 AM');
  });
});

describe('formatRelative', () => {
  const now = Date.UTC(2026, 11, 3, 12, 0, 0);
  const ago = (ms: number): string => formatRelative(new Date(now - ms).toISOString(), now);
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  it.each([
    [0, 'just now'],
    [59_999, 'just now'],
    [MIN, '1m ago'],
    [59 * MIN, '59m ago'],
    [HOUR, '1h ago'],
    [23 * HOUR + 59 * MIN, '23h ago'],
    [DAY, '1d ago'],
    [29 * DAY, '29d ago'],
    [30 * DAY, '1mo ago'],
    [359 * DAY, '11mo ago'],
    [360 * DAY, '1y ago'],
    [800 * DAY, '2y ago'],
  ])('%d ms ago reads %s', (ms, text) => {
    expect(ago(ms)).toBe(text);
  });

  it('reads a timestamp slightly ahead of the clock as just now', () => {
    expect(ago(-5 * MIN)).toBe('just now');
  });

  it('defaults to the current time', () => {
    expect(formatRelative(new Date(Date.now() - 3 * HOUR))).toBe('3h ago');
  });
});

describe('formatStatus', () => {
  it('turns an enum value into a label', () => {
    expect(formatStatus('DEPLOYED')).toBe('Deployed');
    expect(formatStatus('CANCELLED')).toBe('Cancelled');
    expect(formatStatus('USER_ROLE_CHANGED')).toBe('User role changed');
  });
});

describe('formatDuration', () => {
  it.each([
    [0, '0s'],
    [999, '0s'],
    [45_900, '45s'],
    [59_999, '59s'],
    [60_000, '1m 0s'],
    [65_000, '1m 5s'],
    [3_725_000, '62m 5s'],
  ])('%d ms reads %s', (ms, text) => {
    expect(formatDuration(ms)).toBe(text);
  });
});
