import * as fs from 'fs';
import * as path from 'path';
import type { Readable } from 'stream';
import dockerignore from '@balena/dockerignore';
import { pack } from 'tar-fs';
import { readRepoFile } from '@/lib/repo-fs';

// The matcher turns patterns into backtracking JavaScript regexes (Docker's Go ones run in linear
// time), and runs every rule against every path. These limits keep one path check to a few seconds
// even on a 4,000-character path (usually under 1 ms); the time limit bounds the whole walk.
const MAX_RULES = 1000;
const MAX_WILDCARDS = 3;
const MAX_MULTI_WILDCARD_LINES = 20;
const MAX_MATCH_MS = 5000;

/**
 * Packs the build context as a tar stream, leaving out what `.dockerignore`
 * excludes, the way `docker build` does. dockerode's own packing hands the
 * ignore check absolute paths, so no pattern ever matched.
 */
export async function packBuildContext(contextPath: string): Promise<Readable> {
  const rules = (await readRepoFile(path.join(contextPath, '.dockerignore'))) ?? '';
  // The lines the parser keeps: only a `#` in the first column starts a comment.
  const lines = rules.split(/\r?\n/).filter((line) => !line.startsWith('#')).map((line) => line.trim()).filter(Boolean);
  if (lines.length > MAX_RULES) throw new Error(`.dockerignore has ${lines.length} rules: use at most ${MAX_RULES}.`);
  let multiWildcardLines = 0;
  for (const line of lines) {
    // A trailing `**` matches the rest of the path in one step, so it costs nothing.
    const runs = line.replace(/\*\*$/, '').match(/\*+/g) ?? [];
    // Three or more `*` in a row compile to repeated `.*`, which backtracks exponentially within one path check.
    if (/\*{3,}/.test(line) || runs.length > MAX_WILDCARDS || runs.filter((run) => run.length > 1).length > 1) {
      throw new Error(`.dockerignore line "${line}" has too many wildcards: use at most ${MAX_WILDCARDS} * and one ** per line, and never *** in a row.`);
    }
    // The parser copies `[` as it is, so a `*` inside [ ] turns into a character class that crosses `/` and backtracks.
    if (/\[(?:\\.|[^\]\\])*\*/.test(line)) {
      throw new Error(`.dockerignore line "${line}" has a * inside [ ]: take it out of the brackets.`);
    }
    // Two single `*` in one segment backtrack; `**/name` lines (the usual editor templates) do not.
    if (runs.filter((run) => run.length === 1).length > 1) multiWildcardLines += 1;
  }
  if (multiWildcardLines > MAX_MULTI_WILDCARD_LINES) {
    throw new Error(`.dockerignore has ${multiWildcardLines} lines with two or more single *: use at most ${MAX_MULTI_WILDCARD_LINES}.`);
  }
  // Docker reads ( ) { } + | literally; left as they are, they would be regex syntax here.
  const ig = dockerignore({ ignorecase: false }).add(rules.replace(/\\.|[(){}+|]/g, (c) => (c.length > 1 ? c : `\\${c}`)));
  try {
    // Builds every pattern now, so one that cannot be read (`[a-`) fails the build instead of throwing mid-walk.
    ig.ignores('.dockerignore');
  } catch (err) {
    throw new Error(`.dockerignore has a pattern that cannot be read: ${err instanceof Error ? err.message : String(err)}`);
  }
  const exceptions = lines
    .filter((line) => line.startsWith('!'))
    .map((line) => path.posix.normalize(line.slice(1).trim()).replace(/^\//, '') + '/');
  // Like BuildKit, an exception with a wildcard (`!**/*.html`) can match inside any excluded directory.
  const walkAll = exceptions.some((e) => /[*?[\\]/.test(e.replace(/(\/\*\*?)?\/$/, '')));

  let matchMs = 0;
  const context = pack(contextPath, {
    ignore: (absPath) => {
      const rel = path.relative(contextPath, absPath);
      // Docker never excludes these two.
      if (rel === 'Dockerfile' || rel === '.dockerignore') return false;
      if (matchMs > MAX_MATCH_MS) return true;
      const started = performance.now();
      const ignored = ig.ignores(rel);
      matchMs += performance.now() - started;
      if (matchMs > MAX_MATCH_MS) {
        // tar-fs checks a whole directory listing in one go, which would stall every build this worker runs.
        context.destroy(new Error(`Matching files against .dockerignore took over ${MAX_MATCH_MS / 1000} s. Use fewer or simpler patterns.`));
        return true;
      }
      if (!ignored) return false;
      // Like Docker, walk into an excluded directory a `!` rule reaches into (`*` then `!src/**`).
      if (!walkAll && !exceptions.some((e) => e.startsWith(rel + '/'))) return true;
      try {
        return !fs.lstatSync(absPath).isDirectory();
      } catch {
        // A name the host cannot stat (too long, say): leave it out rather than throw inside the walk.
        return true;
      }
    },
  });
  return context;
}
