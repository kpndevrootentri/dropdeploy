/**
 * Adds the analytics page script tag to a static site's HTML files at deploy, while they are staged
 * or just extracted. Best effort: whatever goes wrong, the deploy goes on without the tag.
 */

import * as fs from 'fs';
import * as path from 'path';
import { ANALYTICS_SCRIPT_TAG } from '@/lib/analytics-script';
import { createLogger } from '@/lib/logger';
import { platformSettingsService } from '@/services/platform-settings/platform-settings.service';

const log = createLogger('analytics-tag');

/** Pages tagged per deploy at most, so a huge site cannot hold up its deploy. */
export const MAX_TAGGED_FILES = 2000;

/**
 * `html` with the tag before the last </head> ahead of <body (so one inside an earlier comment or
 * script is passed over), else after <head ...>, else after <!DOCTYPE ...> and <html ...>, else at the
 * start (after any byte order mark). Never ahead of the doctype, which would put the page in quirks mode.
 */
export function withAnalyticsTag(html: string): string {
  const body = html.search(/<body[\s>]/i);
  const head = body >= 0 ? html.slice(0, body) : html;
  const closes = [...head.matchAll(/<\/head\s*>/gi)];
  const close = closes.length ? closes[closes.length - 1].index : -1;
  if (close >= 0) return html.slice(0, close) + ANALYTICS_SCRIPT_TAG + html.slice(close);
  // search + indexOf keeps this linear-time on any input.
  const open = html.search(/<head[\s>]/i);
  const gt = open >= 0 ? html.indexOf('>', open) : -1;
  // Pages are read as latin1, so a UTF-8 BOM is three chars here (\uFEFF if decoded otherwise); the tag must follow it.
  const end = gt >= 0 ? gt + 1 : /^(?:\uFEFF|\xEF\xBB\xBF)?(?:\s*<!doctype[^>]*>)?(?:\s*<html(?:\s[^>]*)?>)?/i.exec(html)![0].length;
  return html.slice(0, end) + ANALYTICS_SCRIPT_TAG + html.slice(end);
}

/** Up to `limit` .html/.htm files under `dir`. Symlinks are never followed: a site's files could point anywhere on the host. */
async function htmlFiles(dir: string, limit: number, found: string[] = []): Promise<string[]> {
  for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
    if (found.length >= limit) break;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await htmlFiles(full, limit, found);
    else if (entry.isFile() && /\.html?$/i.test(entry.name)) found.push(full);
  }
  return found;
}

/** Pages larger than this are left alone: they are read whole into memory. */
export const MAX_TAGGED_BYTES = 5 * 1024 * 1024;

/** Tags each page under `dir` that has no tag yet; returns how many it changed and how many it could not. */
export async function tagHtmlFiles(dir: string): Promise<{ tagged: number; failed: number }> {
  let tagged = 0;
  let failed = 0;
  for (const file of await htmlFiles(dir, MAX_TAGGED_FILES)) {
    // Written aside and renamed over, so a live upload never serves a half-written page; 'wx' never follows a link.
    const tmp = `${file}.entrify-tag-${process.pid}-${Math.random().toString(36).slice(2)}`;
    try {
      // O_NOFOLLOW: a file swapped for a symlink since the listing is refused, not read through.
      const handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      let html: string | null;
      try {
        // latin1 maps bytes one to one, so a page in any ASCII-compatible encoding is written back unchanged.
        html = (await handle.stat()).size > MAX_TAGGED_BYTES ? null : await handle.readFile('latin1');
      } finally {
        await handle.close();
      }
      if (html === null || html.includes('/_entrify/a.js')) continue;
      await fs.promises.writeFile(tmp, withAnalyticsTag(html), { encoding: 'latin1', flag: 'wx' });
      await fs.promises.rename(tmp, file);
      tagged++;
    } catch {
      failed++;
      await fs.promises.unlink(tmp).catch(() => {});
    }
  }
  return { tagged, failed };
}

/**
 * Tags `dir` when the project wants the page script and the platform switch is on.
 * Returns a line for the build log, or null when tagging was not wanted. Never throws.
 */
export async function addAnalyticsTag(dir: string, project: { id: string; analytics: string }): Promise<string | null> {
  try {
    if (project.analytics !== 'full' || !(await platformSettingsService.get()).analyticsScript) return null;
    const { tagged, failed } = await tagHtmlFiles(dir);
    const skipped = failed ? ` Could not add it to ${failed} page${failed === 1 ? '' : 's'}.` : '';
    return `Added the analytics script to ${tagged} page${tagged === 1 ? '' : 's'}.${skipped}\n`;
  } catch (error) {
    log.warn('Could not add the analytics script', { projectId: project.id, error: error instanceof Error ? error.message : String(error) });
    return 'Could not add the analytics script; the site is deployed without it.\n';
  }
}
