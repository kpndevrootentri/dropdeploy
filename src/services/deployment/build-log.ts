/** Most of a build's output kept in memory and stored, in characters (about 1 MB). */
export const MAX_BUILD_LOG_CHARS = 1024 * 1024;

const TRUNCATED = '… earlier output truncated (log over 1 MB) …\n';
/** How far past the cut the tail may move to start on a whole line, so one huge line cannot empty it. */
const LINE_SNAP_CHARS = 4096;

/** `log` itself when it fits in `max` characters, otherwise its tail (failures are read from the end) behind one marker line. */
export function capBuildLog(log: string, max = MAX_BUILD_LOG_CHARS): string {
  if (log.length <= max) return log;
  const cut = log.length - max + TRUNCATED.length;
  // The tail starts on a whole line when one starts near the cut, and never inside an emoji: the database rejects text holding half of one.
  const newline = log.indexOf('\n', cut - 1);
  const lowHalf = log.charCodeAt(cut) >= 0xdc00 && log.charCodeAt(cut) <= 0xdfff;
  return TRUNCATED + log.slice(newline !== -1 && newline < cut + LINE_SNAP_CHARS ? newline + 1 : cut + (lowHalf ? 1 : 0));
}
