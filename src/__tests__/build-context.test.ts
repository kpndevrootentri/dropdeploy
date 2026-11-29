// The default import is the module itself, so jest can spy on its functions.
import fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Readable } from 'stream';
import * as tarStream from 'tar-stream';
import { packBuildContext } from '@/services/docker/build-context';

Object.assign(process.env, {
  DATABASE_URL: 'postgresql://x@localhost/x',
  JWT_SECRET: 'x'.repeat(32),
  ENV_ENCRYPTION_KEY: '0'.repeat(64),
  BASE_DOMAIN: 'app.test',
  NEXT_PUBLIC_BASE_DOMAIN: 'app.test',
});
// Required, not imported: the env above must be set before the service reads its config.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { DockerService } = require('@/services/docker/docker.service');

function write(root: string, file: string, text = 'x'): void {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
}

async function tarEntries(stream: NodeJS.ReadableStream): Promise<string[]> {
  const names: string[] = [];
  const extract = tarStream.extract();
  extract.on('entry', (header, body, next) => {
    names.push(header.name);
    body.on('end', next);
    body.resume();
  });
  await new Promise((resolve, reject) => {
    extract.on('finish', resolve);
    extract.on('error', reject);
    stream.on('error', reject);
    stream.pipe(extract);
  });
  return names.sort();
}

let ctx: string;
beforeEach(() => { ctx = fs.mkdtempSync(path.join(os.tmpdir(), 'build-context-')); });
afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(ctx, { recursive: true, force: true });
});

describe('packBuildContext', () => {
  it('leaves out what .dockerignore excludes, keeping exceptions, the Dockerfile and .dockerignore', async () => {
    write(ctx, '.dockerignore', ['.env*', '!.env.example', '.git', 'node_modules', '!node_modules/keep.js', 'Dockerfile', '.dockerignore'].join('\n'));
    for (const file of ['Dockerfile', 'index.js', 'src/app.js', '.env', '.env.local', '.env.example', '.git/config', 'node_modules/dep.js', 'node_modules/keep.js']) {
      write(ctx, file);
    }

    expect(await tarEntries(await packBuildContext(ctx))).toEqual([
      '.',
      '.dockerignore',
      '.env.example',
      'Dockerfile',
      'index.js',
      // Walked only because a `!` rule reaches into it.
      'node_modules',
      'node_modules/keep.js',
      'src',
      'src/app.js',
    ]);
  });

  it('walks into every excluded directory when a `!` rule has a wildcard, as BuildKit does', async () => {
    write(ctx, '.dockerignore', ['*', '!**/*.html', '!*/package.json'].join('\n'));
    for (const file of ['index.html', 'notes.txt', 'site/about.html', 'site/draft.txt', 'api/package.json', 'api/server.js']) write(ctx, file);

    expect(await tarEntries(await packBuildContext(ctx))).toEqual(['.', '.dockerignore', 'api', 'api/package.json', 'index.html', 'site', 'site/about.html']);
  });

  it('matches ( ) + literally, as Docker does', async () => {
    write(ctx, '.dockerignore', ['report(1).pdf', 'c++'].join('\n'));
    for (const file of ['report(1).pdf', 'report1.pdf', 'c++/main.cpp', 'index.html']) write(ctx, file);

    expect(await tarEntries(await packBuildContext(ctx))).toEqual(['.', '.dockerignore', 'index.html', 'report1.pdf']);
  });

  it('fails on a line with too many wildcards or a pattern it cannot read, before walking anything', async () => {
    write(ctx, 'a'.repeat(200));
    write(ctx, '.dockerignore', '*a*a*a*a*a*a*b');
    await expect(packBuildContext(ctx)).rejects.toThrow('.dockerignore line "*a*a*a*a*a*a*b" has too many wildcards');
    write(ctx, '.dockerignore', '**/a/**/b');
    await expect(packBuildContext(ctx)).rejects.toThrow('too many wildcards');
    for (const line of [`${'*'.repeat(200)}x`, '*a***b', 'docs/****']) {
      write(ctx, '.dockerignore', line);
      await expect(packBuildContext(ctx)).rejects.toThrow(`.dockerignore line "${line}" has too many wildcards`);
    }
    for (const line of ['[a*[a*[a*b', '[\\]a*[\\]a*[\\]a*b', '[a*]']) {
      write(ctx, '.dockerignore', line);
      await expect(packBuildContext(ctx)).rejects.toThrow(`.dockerignore line "${line}" has a * inside [ ]`);
    }
    write(ctx, '.dockerignore', 'docs/[a-');
    await expect(packBuildContext(ctx)).rejects.toThrow('.dockerignore has a pattern that cannot be read');
  });

  it('checks the lines the parser keeps: only a # in the first column is a comment', async () => {
    write(ctx, '.dockerignore', '#*a*a*a*a*a*a*b');
    (await packBuildContext(ctx)).destroy();
    for (const line of [' #*a*a*a*a*a*a*b', '﻿#*a*a*a*a*a*a*b']) {
      write(ctx, '.dockerignore', line);
      await expect(packBuildContext(ctx)).rejects.toThrow('has too many wildcards');
    }
  });

  it('limits the whole file, not only each line', async () => {
    write(ctx, '.dockerignore', Array(21).fill('*a*a*b').join('\n'));
    await expect(packBuildContext(ctx)).rejects.toThrow('.dockerignore has 21 lines with two or more single *: use at most 20.');
    write(ctx, '.dockerignore', Array.from({ length: 1001 }, (_, i) => `file${i}`).join('\n'));
    await expect(packBuildContext(ctx)).rejects.toThrow('.dockerignore has 1001 rules: use at most 1000.');
  });

  it('keeps accepting brackets without a * inside them', async () => {
    write(ctx, '.dockerignore', ['*.py[cod]', '[Bb]in/*'].join('\n'));
    for (const file of ['x.pyc', 'Bin/a.txt', 'main.py']) write(ctx, file);

    expect((await tarEntries(await packBuildContext(ctx))).sort()).toEqual(['.', '.dockerignore', 'Bin', 'main.py']);
  });

  it('packs the .dockerignore VS Code generates, whose 22 lines start with **/', async () => {
    const vscode = ['.classpath', '.dockerignore', '.env', '.git', '.gitignore', '.project', '.settings', '.toolstarget', '.vs',
      '.vscode', '*.*proj.user', '*.dbmdl', '*.jfm', 'charts', 'docker-compose*', 'compose*', 'Dockerfile*', 'node_modules',
      'npm-debug.log', 'obj', 'secrets.dev.yaml', 'values.dev.yaml'].map((name) => `**/${name}`);
    write(ctx, '.dockerignore', [...vscode, 'LICENSE', 'README.md'].join('\n'));
    write(ctx, 'index.js');
    write(ctx, 'node_modules/pkg/index.js');
    write(ctx, 'README.md');

    expect((await tarEntries(await packBuildContext(ctx))).sort()).toEqual(['.', '.dockerignore', 'index.js']);
  });

  it('fails the walk once matching has taken 5 s in all, however many files there are', async () => {
    write(ctx, '.dockerignore', '*.log');
    for (const file of ['a.txt', 'b.txt', 'c.txt']) write(ctx, file);
    // Each check appears to take 3 s, so the second one goes over.
    let now = 0;
    jest.spyOn(performance, 'now').mockImplementation(() => (now += 3000));

    await expect(tarEntries(await packBuildContext(ctx))).rejects.toThrow('Matching files against .dockerignore took over 5 s');
  });

  it('leaves out an excluded entry it cannot stat instead of throwing inside the walk', async () => {
    write(ctx, '.dockerignore', ['*', '!index.html', '!deep/keep'].join('\n'));
    for (const file of ['index.html', 'deep/keep']) write(ctx, file);
    const lstat = fs.lstatSync;
    jest.spyOn(fs, 'lstatSync').mockImplementation(((p: fs.PathLike, ...rest: never[]) => {
      if (String(p).endsWith('deep')) throw Object.assign(new Error('ENAMETOOLONG: name too long'), { code: 'ENAMETOOLONG' });
      return lstat(p, ...rest);
    }) as typeof fs.lstatSync);

    expect(await tarEntries(await packBuildContext(ctx))).toEqual(['.', '.dockerignore', 'index.html']);
  });
});

describe('DockerService.buildImage', () => {
  it('stops packing the context when the daemon call fails, so the walk cannot outlive the build', async () => {
    write(ctx, 'index.html');
    const service = new DockerService({ socketPath: '/nonexistent.sock' });
    let closed = false;
    jest.spyOn(service['docker'], 'buildImage').mockImplementation(async (context) => {
      (context as Readable).once('close', () => { closed = true; });
      throw new Error('no daemon');
    });
    await expect(service.buildImage({ slug: 'site', type: 'STATIC' }, ctx)).rejects.toThrow('no daemon');
    // A walk nothing reads keeps files open, and an error from it has no listener and crashes the process.
    expect(closed).toBe(true);
  });

  it('names the root .env files the build leaves out', async () => {
    for (const file of ['index.html', '.env.production', '.env']) write(ctx, file);
    const service = new DockerService({ socketPath: '/nonexistent.sock' });
    jest.spyOn(service['docker'], 'buildImage').mockRejectedValue(new Error('no daemon'));
    const lines: string[] = [];
    await expect(service.buildImage({ slug: 'site', type: 'STATIC' }, ctx, {}, [], (line: string) => lines.push(line))).rejects.toThrow('no daemon');

    expect(lines).toEqual(['Left out of the build by .dockerignore: .env, .env.production. Set the values the build or app needs under Project → Env Vars.\n']);
  });
});
