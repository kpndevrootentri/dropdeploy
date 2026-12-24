import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const settings = { analyticsScript: true };
jest.mock('@/services/platform-settings/platform-settings.service', () => ({
  platformSettingsService: { get: () => Promise.resolve(settings) },
}));

import { ANALYTICS_SCRIPT_TAG } from '@/lib/analytics-script';
import { addAnalyticsTag, MAX_TAGGED_BYTES, withAnalyticsTag } from '@/services/deployment/analytics-tag';

const T = ANALYTICS_SCRIPT_TAG;

describe('withAnalyticsTag', () => {
  it('goes before </head>, else after <head ...>, else after the doctype and <html>, else first', () => {
    expect(withAnalyticsTag('<html><head><title>x</title></HEAD><body></body>')).toBe(`<html><head><title>x</title>${T}</HEAD><body></body>`);
    expect(withAnalyticsTag('<head lang="en"><p>hi')).toBe(`<head lang="en">${T}<p>hi`);
    expect(withAnalyticsTag('<header>hi</header>')).toBe(`${T}<header>hi</header>`);
  });

  it('never goes ahead of the doctype', () => {
    expect(withAnalyticsTag('<!DOCTYPE html>\n<html lang="en"><p>hi')).toBe(`<!DOCTYPE html>\n<html lang="en">${T}<p>hi`);
    expect(withAnalyticsTag('<!doctype html><p>hi')).toBe(`<!doctype html>${T}<p>hi`);
  });

  it('skips a byte order mark, read as latin1 or as UTF-8', () => {
    for (const bom of ['\xEF\xBB\xBF', '\uFEFF']) {
      expect(withAnalyticsTag(`${bom}<!DOCTYPE html><p>hi`)).toBe(`${bom}<!DOCTYPE html>${T}<p>hi`);
      expect(withAnalyticsTag(`${bom}<!DOCTYPE html>\n<html lang="en"><p>hi`)).toBe(`${bom}<!DOCTYPE html>\n<html lang="en">${T}<p>hi`);
      expect(withAnalyticsTag(`${bom}<p>hi`)).toBe(`${bom}${T}<p>hi`);
      expect(withAnalyticsTag(`${bom}<!DOCTYPE html><head></head>`)).toBe(`${bom}<!DOCTYPE html><head>${T}</head>`);
      expect(withAnalyticsTag(`${bom}<!DOCTYPE html><head><p>hi`)).toBe(`${bom}<!DOCTYPE html><head>${T}<p>hi`);
    }
  });

  it('takes the last </head> before <body, not one in an earlier comment, nor one in the body', () => {
    expect(withAnalyticsTag('<head><!-- </head> --></head><body>"</head>"</body>'))
      .toBe(`<head><!-- </head> -->${T}</head><body>"</head>"</body>`);
  });

  it('takes linear time on large inputs', () => {
    for (const html of ['<head '.repeat(200_000), '<html '.repeat(200_000), '</head'.repeat(200_000), '<!doctype '.repeat(200_000), `<!doctype html>${'<html '.repeat(200_000)}`, '<body '.repeat(200_000)]) {
      const start = performance.now();
      withAnalyticsTag(html);
      expect(performance.now() - start).toBeLessThan(250);
    }
  });
});

describe('addAnalyticsTag', () => {
  let dir: string;
  let outside: string;
  beforeEach(async () => {
    settings.analyticsScript = true;
    dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tag-site-'));
    outside = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tag-host-'));
    await fs.promises.mkdir(path.join(dir, 'docs'));
    await fs.promises.writeFile(path.join(dir, 'index.html'), '<html><head></head><body>caf\xe9</body></html>', 'latin1');
    await fs.promises.writeFile(path.join(dir, 'docs', 'a.htm'), '<p>a</p>');
    await fs.promises.writeFile(path.join(dir, 'tagged.html'), '<head><script src="/_entrify/a.js"></script></head>');
    await fs.promises.writeFile(path.join(dir, 'app.js'), '</head>');
    await fs.promises.writeFile(path.join(outside, 'host.html'), '<head></head>');
    await fs.promises.symlink(path.join(outside, 'host.html'), path.join(dir, 'link.html'));
    await fs.promises.symlink(outside, path.join(dir, 'linked-dir'));
  });
  afterEach(async () => {
    await fs.promises.rm(dir, { recursive: true, force: true });
    await fs.promises.rm(outside, { recursive: true, force: true });
  });

  it('tags each untagged page, byte for byte otherwise, and never writes through a symlink', async () => {
    expect(await addAnalyticsTag(dir, { id: 'p1', analytics: 'full' })).toBe('Added the analytics script to 2 pages.\n');
    expect(await fs.promises.readFile(path.join(dir, 'index.html'), 'latin1')).toBe(`<html><head>${T}</head><body>caf\xe9</body></html>`);
    expect(await fs.promises.readFile(path.join(dir, 'docs', 'a.htm'), 'utf8')).toBe(`${T}<p>a</p>`);
    expect(await fs.promises.readFile(path.join(dir, 'tagged.html'), 'utf8')).not.toContain(T);
    expect(await fs.promises.readFile(path.join(dir, 'app.js'), 'utf8')).toBe('</head>');
    expect(await fs.promises.readFile(path.join(outside, 'host.html'), 'utf8')).toBe('<head></head>');
  });

  it('does nothing unless the site is on full and the platform switch is on', async () => {
    expect(await addAnalyticsTag(dir, { id: 'p1', analytics: 'server' })).toBeNull();
    settings.analyticsScript = false;
    expect(await addAnalyticsTag(dir, { id: 'p1', analytics: 'full' })).toBeNull();
    expect(await fs.promises.readFile(path.join(dir, 'docs', 'a.htm'), 'utf8')).toBe('<p>a</p>');
  });

  it('skips pages over the size limit and counts pages it could not tag', async () => {
    await fs.promises.writeFile(path.join(dir, 'big.html'), Buffer.alloc(MAX_TAGGED_BYTES + 1, 'a'));
    await fs.promises.writeFile(path.join(dir, 'locked.html'), '<head></head>');
    await fs.promises.chmod(path.join(dir, 'locked.html'), 0o000);
    const line = await addAnalyticsTag(dir, { id: 'p1', analytics: 'full' });
    await fs.promises.chmod(path.join(dir, 'locked.html'), 0o644);
    expect(line).toBe('Added the analytics script to 2 pages. Could not add it to 1 page.\n');
    expect((await fs.promises.stat(path.join(dir, 'big.html'))).size).toBe(MAX_TAGGED_BYTES + 1);
    expect((await fs.promises.readdir(dir)).filter((f) => f.includes('entrify-tag'))).toEqual([]);
  });

  it('reports a failure instead of throwing', async () => {
    expect(await addAnalyticsTag(path.join(dir, 'missing'), { id: 'p1', analytics: 'full' })).toMatch(/Could not add/);
  });
});
