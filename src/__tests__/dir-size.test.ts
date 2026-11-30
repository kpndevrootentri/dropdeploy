import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { folderSizes } from '@/lib/dir-size';
import { SITE_FOLDER } from '@/lib/disk-usage';

describe('folderSizes', () => {
  let root: string;
  let outside: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'dir-size-'));
    outside = mkdtempSync(path.join(tmpdir(), 'dir-size-outside-'));
    writeFileSync(path.join(outside, 'big.bin'), Buffer.alloc(5000));

    mkdirSync(path.join(root, 'blog', 'assets', 'img'), { recursive: true });
    writeFileSync(path.join(root, 'blog', 'index.html'), Buffer.alloc(100));
    writeFileSync(path.join(root, 'blog', 'assets', 'img', 'logo.png'), Buffer.alloc(200));
    // Neither followed nor counted.
    symlinkSync(outside, path.join(root, 'blog', 'escape'));
    symlinkSync(path.join(outside, 'big.bin'), path.join(root, 'blog', 'big.bin'));
    symlinkSync(outside, path.join(root, 'linked'));

    mkdirSync(path.join(root, 'empty'));
    // A deploy's staging folder is not a site.
    mkdirSync(path.join(root, 'blog.next-abc'));
    writeFileSync(path.join(root, 'blog.next-abc', 'index.html'), Buffer.alloc(100));
    writeFileSync(path.join(root, 'stray.txt'), Buffer.alloc(100));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it('sizes each site folder without following symlinks', async () => {
    await expect(folderSizes(root, SITE_FOLDER, { maxEntries: 1000, timeoutMs: 10_000 }))
      .resolves.toEqual({ sizes: { blog: 300, empty: 0 }, complete: true });
  });

  it('stops after the entry cap and says the sizes are partial', async () => {
    const result = await folderSizes(root, SITE_FOLDER, { maxEntries: 2, timeoutMs: 10_000 });
    expect(result.complete).toBe(false);
    expect(result.sizes.blog ?? 0).toBeLessThan(300);
  });

  it('stops once the time is up', async () => {
    await expect(folderSizes(root, SITE_FOLDER, { maxEntries: 1000, timeoutMs: -1 }))
      .resolves.toMatchObject({ complete: false });
  });

  it('returns nothing when the folder does not exist yet', async () => {
    await expect(folderSizes(path.join(root, 'missing'), SITE_FOLDER, { maxEntries: 10, timeoutMs: 1000 }))
      .resolves.toEqual({ sizes: {}, complete: true });
  });
});
