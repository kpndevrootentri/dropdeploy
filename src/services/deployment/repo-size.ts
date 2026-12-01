import * as fs from 'fs';
import * as path from 'path';

const MB = 1024 * 1024;

const isMissing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ENOENT';

/**
 * Why a cloned repository is too big to build, or null when it is within the
 * limits. Counts every entry (files, folders, symlinks) and the bytes of
 * regular files, outside the top-level .git unless `withGit`. Symlinks are
 * never followed, so a link out of the repo or a link loop is one entry. Stops
 * at the first limit passed, so a repo of a million files is not walked to the
 * end. Entries that vanish mid-walk (git's temporary files while it clones) are skipped.
 */
export async function repoOverLimit(
  workDir: string,
  { maxMb, maxFiles, withGit = false }: { maxMb: number; maxFiles: number; withGit?: boolean },
): Promise<string | null> {
  const gitNote = withGit ? 'with' : 'without';
  let bytes = 0;
  let files = 0;
  const dirs = [workDir];
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    // Streams the entries: a folder of a million files is never listed whole.
    const entries = await fs.promises.opendir(/*turbopackIgnore: true*/ dir).catch((err) => {
      if (isMissing(err)) return null;
      throw err;
    });
    if (!entries) continue;
    for await (const entry of entries) {
      if (!withGit && dir === workDir && entry.name === '.git') continue;
      const full = path.join(/*turbopackIgnore: true*/ dir, entry.name);
      const stat = await fs.promises.lstat(full).catch((err) => {
        if (isMissing(err)) return null;
        throw err;
      });
      if (!stat) continue;
      files++;
      if (stat.isDirectory()) dirs.push(full);
      else if (stat.isFile()) bytes += stat.size;
      if (bytes > maxMb * MB) {
        return `The repository is over ${Math.floor(bytes / MB)} MB ${gitNote} .git, past the ${maxMb} MB limit. ` +
          'Keep large media such as videos out of the repository; host it elsewhere and link to it.';
      }
      if (files > maxFiles) {
        return `The repository has more than the ${maxFiles} files and folders allowed (${withGit ? 'counting' : 'not counting'} .git). ` +
          'Keep dependencies, build output and large media out of it; host media elsewhere and link to it.';
      }
    }
  }
  return null;
}
