/** Most of a build's output kept in memory and stored, in characters (about 1 MB). */
export const MAX_BUILD_LOG_CHARS = 1024 * 1024;

/** The Redis pub/sub channel a running build's log goes out on, to the log stream route. */
export const buildLogChannel = (deploymentId: string): string => `build:${deploymentId}`;

/**
 * A message on that channel, as JSON: `text`, logged after the first `at` characters of output
 * (see loggedChars), the end of the build, whose final log ends after `at` characters, or a
 * worker restart that cut the build short, after which a re-run of its job logs again from 0.
 */
export type BuildLogMessage = { at: number; text: string } | { at: number; done: true } | { at: 0; restart: true };

/** Heads a capped log. It counts the output cut, so a capped log still says where in the output it ends. */
const truncatedMarker = (chars: number): string => `… ${chars} characters of earlier output truncated (log over 1 MB) …\n`;
/** Parses truncatedMarker: keep the two in step, or loggedChars stops seeing the cut. */
const TRUNCATED_MARKER_RE = /^… (\d+) characters of earlier output truncated \(log over 1 MB\) …\n/;
/** How far past the cut the tail may move to start on a whole line, so one huge line cannot empty it. */
const LINE_SNAP_CHARS = 4096;

/**
 * How many characters of build output `log` ends after: its length, plus what a cap cut, less the marker saying so.
 * @example loggedChars('… 10 characters of earlier output truncated (log over 1 MB) …\nab\n') === 13 // 10 cut + 'ab\n'
 */
export function loggedChars(log: string): number {
  const marker = TRUNCATED_MARKER_RE.exec(log);
  return marker ? Number(marker[1]) + log.length - marker[0].length : log.length;
}

/**
 * The part of `log` after the first `offset` characters of output (see loggedChars), less any of it a cap cut.
 * @example logAfter('a\nb\n', 2) === 'b\n'
 * @example logAfter('… 10 characters of earlier output truncated (log over 1 MB) …\nab\n', 11) === 'b\n'
 */
export function logAfter(log: string, offset: number): string {
  const kept = TRUNCATED_MARKER_RE.exec(log)?.[0].length ?? 0;
  return log.slice(Math.max(kept, offset - loggedChars(log) + log.length));
}

/** `log` itself when it fits in `max` characters, otherwise its tail (failures are read from the end) behind one marker line. */
export function capBuildLog(log: string, max = MAX_BUILD_LOG_CHARS): string {
  if (log.length <= max) return log;
  const total = loggedChars(log);
  // Leaves room for the marker's longest possible count, so the result fits in max.
  const cut = log.length - max + truncatedMarker(total).length;
  // The tail starts on a whole line when one starts near the cut, and never inside an emoji: the database rejects text holding half of one.
  const newline = log.indexOf('\n', cut - 1);
  const lowHalf = log.charCodeAt(cut) >= 0xdc00 && log.charCodeAt(cut) <= 0xdfff;
  const tail = log.slice(newline !== -1 && newline < cut + LINE_SNAP_CHARS ? newline + 1 : cut + (lowHalf ? 1 : 0));
  return truncatedMarker(total - tail.length) + tail;
}
