import { promises as fs, type Dirent } from 'fs';
import * as path from 'path';

// An entry that vanishes mid-walk (a deploy replacing its site) or can't be read counts as empty:
// the sizes are a report, so a lower bound beats failing the whole table.
const readdir = (dir: string): Promise<Dirent[]> =>
  fs.readdir(dir, { withFileTypes: true }).catch(() => []);

/**
 * Bytes of regular files in each subfolder of `root` whose name matches
 * `names`. Symlinks are neither followed nor counted. One site can hold any
 * number of files, so the walk stops after `maxEntries` entries or
 * `timeoutMs` in total and then returns `complete: false` with what it has.
 */
export async function folderSizes(
  root: string,
  names: RegExp,
  { maxEntries, timeoutMs }: { maxEntries: number; timeoutMs: number },
): Promise<{ sizes: Record<string, number>; complete: boolean }> {
  const deadline = Date.now() + timeoutMs;
  let left = maxEntries;
  const sizes: Record<string, number> = {};
  for (const top of await readdir(root)) {
    // A Dirent describes the entry itself: a symlink is neither a directory nor a file.
    if (!top.isDirectory() || !names.test(top.name)) continue;
    sizes[top.name] = 0;
    const stack = [path.join(root, top.name)];
    while (stack.length > 0) {
      const dir = stack.pop() as string;
      for (const entry of await readdir(dir)) {
        if (--left < 0 || Date.now() > deadline) return { sizes, complete: false };
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) stack.push(full);
        else if (entry.isFile()) sizes[top.name] += (await fs.lstat(full).catch(() => null))?.size ?? 0;
      }
    }
  }
  return { sizes, complete: true };
}
