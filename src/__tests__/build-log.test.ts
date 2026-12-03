import { capBuildLog, logAfter, loggedChars } from '@/services/deployment/build-log';

const MARKER = /^… \d+ characters of earlier output truncated \(log over 1 MB\) …\n/;
/** True when every surrogate is half of a pair: a lone one is a code point of its own under the u flag. */
const wellFormed = (s: string): boolean => !/\p{Cs}/u.test(s);

describe('capBuildLog', () => {
  it('leaves a log that fits unchanged', () => {
    expect(capBuildLog('a\nb\n', 100)).toBe('a\nb\n');
    expect(capBuildLog('x'.repeat(100), 100)).toBe('x'.repeat(100));
  });

  it('keeps the tail within the cap, behind one marker line', () => {
    const log = Array.from({ length: 50 }, (_, i) => `line ${i}\n`).join('');
    const capped = capBuildLog(log, 200);
    expect(capped.length).toBeLessThanOrEqual(200);
    expect(capped.length).toBeGreaterThan(190);
    expect(capped).toMatch(new RegExp(MARKER.source + /line \d+\n/.source));
    expect(capped.endsWith('line 48\nline 49\n')).toBe(true);
    expect(capped).not.toContain('line 0\n');
  });

  it('never repeats the marker when an already capped log is capped again', () => {
    const again = capBuildLog(capBuildLog('x\n'.repeat(500), 200) + 'y\n'.repeat(50), 200);
    expect(again.length).toBeLessThanOrEqual(200);
    expect(again.match(/truncated/g)).toHaveLength(1);
    expect(again.endsWith('y\n'.repeat(50))).toBe(true);
  });

  it('starts the tail on a whole line, never inside an emoji, wherever the cut lands', () => {
    const log = Array.from({ length: 40 }, (_, i) => `step ${i} 🚀✅🎉 done\n`).join('');
    for (let max = 100; max < 140; max++) {
      const capped = capBuildLog(log, max);
      expect(wellFormed(capped)).toBe(true);
      expect(capped.length).toBeLessThanOrEqual(max);
      expect(capped.match(/truncated/g)).toHaveLength(1);
      expect(capped.replace(MARKER, '')).toMatch(/^step \d+ 🚀✅🎉 done\n/);
      expect(capped.endsWith('step 39 🚀✅🎉 done\n')).toBe(true);
    }
  });

  it('skips half an emoji at the cut when the tail holds no line break', () => {
    const log = '🚀'.repeat(200);
    for (const max of [100, 101]) {
      const capped = capBuildLog(log, max);
      expect(wellFormed(capped)).toBe(true);
      expect(capped.length).toBeLessThanOrEqual(max);
      expect(capped.length).toBeGreaterThanOrEqual(max - 1);
      expect(capped.replace(MARKER, '')).toMatch(/^(🚀)+$/u);
    }
  });

  it('keeps nearly the whole cap when the next line break is far past the cut', () => {
    for (const log of ['start\n' + 'x'.repeat(20_000) + '\n', 'start\n' + '🚀'.repeat(10_000) + '\n']) {
      for (const max of [10_000, 10_001]) {
        const capped = capBuildLog(log, max);
        expect(wellFormed(capped)).toBe(true);
        expect(capped.length).toBeLessThanOrEqual(max);
        expect(capped.length).toBeGreaterThanOrEqual(max - 1);
        expect(capped.match(/truncated/g)).toHaveLength(1);
        expect(capped.endsWith(log.slice(-100))).toBe(true);
      }
    }
  });
});

describe('loggedChars and logAfter', () => {
  it('say where in the output a log ends, through any number of caps, and what follows an offset', () => {
    let output = '';
    let log = '';
    for (let i = 0; i < 300; i++) {
      const line = `line ${i} 🚀\n`;
      output += line;
      log = capBuildLog(log + line, 200);
      expect(loggedChars(log)).toBe(output.length);
    }
    expect(log).toMatch(MARKER);
    const last = 'line 299 🚀\n';
    expect(logAfter(log, output.length - last.length)).toBe(last);
    expect(logAfter(log, output.length)).toBe('');
    // Output a cap cut is gone: an offset before what the log kept gives all it kept, and no part of the marker.
    expect(logAfter(log, 0)).toBe(log.replace(MARKER, ''));
    expect(loggedChars('a\nb\n')).toBe(4);
    expect(logAfter('a\nb\n', 2)).toBe('b\n');
  });
});
