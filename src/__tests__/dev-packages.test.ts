import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { missingPackage, planDevPrune } from '@/services/docker/dev-packages';
import { DOCKERFILE_TEMPLATES, withDevPrune } from '@/services/docker/dockerfile.templates';

function repo(files: Record<string, string | object>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-packages-'));
  for (const [name, content] of Object.entries({ 'package-lock.json': '{}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return dir;
}

const pkg = (over: object = {}) => ({
  scripts: { build: 'next build', start: 'next start' },
  dependencies: { next: '15.0.0', react: '19.0.0' },
  devDependencies: { typescript: '5.6.0', eslint: '9.0.0', '@types/react': '19.0.0' },
  ...over,
});

describe('planDevPrune', () => {
  it('leaves the decision to the image build for a plain Next.js app', async () => {
    const plan = await planDevPrune(repo({ 'package.json': pkg(), 'next.config.mjs': 'export default { reactStrictMode: true };' }), {});
    expect(plan).toEqual({
      prune: true,
      message: 'Dev packages: checked after the build.',
      devDeps: ['typescript', 'eslint', '@types/react'],
      // No command for @types/react.
      commands: new Map([['typescript', 'typescript'], ['eslint', 'eslint']]),
      dependencies: new Set(['next', 'react']),
    });
  });

  it('slims a default create-next-app, and leaves Pages Router apps and server externals to the build check', async () => {
    const dir = repo({
      'package.json': pkg({
        dependencies: { next: '16.5.3', react: '19.3.1', 'react-dom': '19.3.1' },
        devDependencies: { '@tailwindcss/turbopack': '4', '@types/node': '^20', '@types/react': '^19', eslint: '^10', 'eslint-config-next': '16', tailwindcss: '4', typescript: '^5' },
      }),
      'next.config.ts': 'export default { turbopack: { rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } } }, serverExternalPackages: ["pg"] };',
      'pages/api/hello.ts': "import pg from 'pg';",
      'models/db.ts': "import mongoose from 'mongoose';",
    });
    expect(await planDevPrune(dir, {})).toMatchObject({ prune: true });
  });

  it('does not count node as a dev command because of @types/node', async () => {
    const dir = repo({ 'package.json': pkg({ scripts: { start: 'node .next/standalone/server.js' }, devDependencies: { '@types/node': '20' } }) });
    expect(await planDevPrune(dir, {})).toMatchObject({ prune: true });
  });

  it('keeps dev packages without a package-lock.json', async () => {
    const dir = repo({ 'package.json': pkg() });
    fs.unlinkSync(path.join(dir, 'package-lock.json'));
    expect(await planDevPrune(dir, {})).toMatchObject({ prune: false, message: 'Kept dev packages: no package-lock.json.' });
  });

  it.each([
    ['a pnpm project', { 'pnpm-lock.yaml': '' }, 'only npm projects are slimmed for now'],
    ['a yarn project', { 'yarn.lock': '' }, 'only npm projects are slimmed for now'],
    ['a custom server', { 'server.js': "require('next')" }, 'server.js is a custom server'],
    ['a dev package name the shell step cannot take', { 'package.json': pkg({ devDependencies: { "x'; rm -rf /": '1' } }) }, `"x'; rm -rf /" is not a plain npm package name`],
  ])('keeps dev packages for %s', async (_, files, why) => {
    const dir = repo({ 'package.json': pkg({ devDependencies: { typescript: '5', '@next/bundle-analyzer': '15' } }), ...files });
    expect(await planDevPrune(dir, {})).toMatchObject({ prune: false, message: `Kept dev packages: ${why}.` });
  });

  it.each([
    ['prisma migrate deploy && next start', 'prisma'],
    ['tsx server.ts', 'tsx'],
    ['npx drizzle-kit migrate && next start', 'drizzle-kit'],
  ])('keeps dev packages when the start script runs one: %s', async (start, dep) => {
    const dir = repo({ 'package.json': pkg({ scripts: { start }, devDependencies: { [dep]: '1', eslint: '9' } }) });
    expect(await planDevPrune(dir, {})).toMatchObject({ prune: false, message: `Kept dev packages: the start script runs ${dep}.` });
  });

  it('keeps dev packages for workspaces', async () => {
    expect(await planDevPrune(repo({ 'package.json': pkg({ workspaces: ['packages/*'] }) }), {}))
      .toMatchObject({ prune: false, message: 'Kept dev packages: package.json has workspaces.' });
  });

  it.each([
    ['^14.2.0', false],
    ['latest', false],
    ['^15.1.0', true],
    ['16.0.0', true],
  ])('next.config.ts with next %s prunes: %s', async (next, prune) => {
    const dir = repo({ 'package.json': pkg({ dependencies: { next } }), 'next.config.ts': 'const c = {}; export default c;' });
    expect(await planDevPrune(dir, {})).toMatchObject(prune
      ? { prune: true }
      : { prune: false, message: 'Kept dev packages: next.config.ts needs typescript when the app starts.' });
  });

  it.each([
    ['prestart', { prestart: 'prisma migrate deploy', start: 'next start' }, 'prisma', 'prestart'],
    ['poststart', { start: 'next start', poststart: 'tsx notify.ts' }, 'tsx', 'poststart'],
    ['a script start runs', { start: 'npm run migrate && next start', migrate: 'prisma migrate deploy' }, 'prisma', 'migrate'],
    ['scripts run-s runs by glob', { start: 'run-s start:*', 'start:db': 'prisma db push', 'start:web': 'next start' }, 'prisma', 'start:db'],
    ['a known bin name', { start: 'dotenv -e .env.prod -- next start' }, 'dotenv-cli', 'start'],
  ])('keeps dev packages when %s calls one', async (_, scripts, dep, script) => {
    const dir = repo({ 'package.json': pkg({ scripts, devDependencies: { [dep]: '1', eslint: '9' } }) });
    expect(await planDevPrune(dir, {})).toMatchObject({ prune: false, message: `Kept dev packages: the ${script} script runs ${dep}.` });
  });

  it("matches a dev package's real bin names from node_modules", async () => {
    const dir = repo({
      'package.json': pkg({ scripts: { start: 'migrate-up && next start' }, devDependencies: { 'db-tools': '1' } }),
      'node_modules/db-tools/package.json': { name: 'db-tools', bin: { 'migrate-up': 'bin/up.js' } },
    });
    const plan = await planDevPrune(dir, {});
    expect(plan).toMatchObject({ prune: false, message: 'Kept dev packages: the start script runs db-tools.' });
    expect(plan?.commands.get('migrate-up')).toBe('db-tools');
  });

  it('keeps dev packages when the project sets KEEP_DEV_PACKAGES', async () => {
    expect(await planDevPrune(repo({ 'package.json': pkg() }), { KEEP_DEV_PACKAGES: 'true' }))
      .toMatchObject({ prune: false, message: 'Kept dev packages: KEEP_DEV_PACKAGES is set.' });
  });

  it('does not mistake a longer name or a word in a script for a dev package', async () => {
    const dir = repo({
      'package.json': pkg({ scripts: { start: 'next start --keepAliveTimeout 5000' }, devDependencies: { eslint: '9', 'eslint-config-next': '15' } }),
      'next.config.mjs': "import x from 'eslint-config-next-extra';",
    });
    expect(await planDevPrune(dir, {})).toMatchObject({ prune: true });
  });

  it('has nothing to decide without package.json, with a broken one, or with no dev packages', async () => {
    expect(await planDevPrune(repo({}), {})).toBeNull();
    expect(await planDevPrune(repo({ 'package.json': '{ nope' }), {})).toBeNull();
    expect(await planDevPrune(repo({ 'package.json': pkg({ devDependencies: {} }) }), {})).toBeNull();
  });
});

describe('missingPackage', () => {
  const commands = new Map([['prisma', 'prisma'], ['run-s', 'npm-run-all']]);

  it.each([
    ["Error: Cannot find module 'typescript'", 'typescript'],
    ["Error: Cannot find module 'dotenv/config'\nRequire stack: ...", 'dotenv'],
    ["Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@scope/tool' imported from /app/server.mjs", '@scope/tool'],
    ["Error: Cannot find module 'left-pad'", 'left-pad'],
    ['sh: 1: prisma: not found', 'prisma'],
    ['sh: run-s: not found', 'npm-run-all'],
    ['/bin/sh: line 1: ./node_modules/.bin/prisma: command not found', 'prisma'],
  ])('names the package in %j', (output, name) => {
    expect(missingPackage(output, commands, new Set(['next']))).toBe(name);
  });

  it.each([
    ['Error: listen EADDRINUSE: address already in use :::3000'],
    ["Error: Cannot find module './lib/db'"],
    ["Error: Cannot find module 'node:sqlite'"],
    ['sh: 1: python: not found'],
    ['The app did not start listening on 0.0.0.0:3000 within 90s.'],
    // Under dependencies: the prune never removes it, so a rebuild would not help.
    ["Error: Cannot find module 'next/dist/server/lib/start-server'"],
  ])('names none for %j, so the deploy fails as before', (output) => {
    expect(missingPackage(output, commands, new Set(['next']))).toBeNull();
  });
});

describe('withDevPrune', () => {
  it('checks the built server code right after the Next.js build, before the runner copies node_modules', () => {
    const dockerfile = withDevPrune(DOCKERFILE_TEMPLATES.NEXTJS, ['@types/node', 'pg']);
    expect(dockerfile).toContain(`RUN npm run build\nRUN printf '%s\\n' 'require("pg"' 'require("pg/' 'require("pg-'`);
    expect(dockerfile).not.toContain('@types/node');
    expect(dockerfile.indexOf('npm prune')).toBeLessThan(dockerfile.indexOf('COPY --from=builder --chown=node:node /app/node_modules'));
    expect(DOCKERFILE_TEMPLATES.NEXTJS).not.toContain('npm prune');
  });

  it('prunes without a check when every dev package is a type package', () => {
    expect(withDevPrune(DOCKERFILE_TEMPLATES.NEXTJS, ['@types/node'])).toContain('RUN npm run build\nRUN npm prune --omit=dev && echo "Slim image');
  });

  /** Runs the generated shell step in a fake build dir, with npm stubbed, and returns what it printed. */
  function runStep(devDeps: string[], files: Record<string, string>): string {
    const dir = repo(files);
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(path.join(dir, 'bin', 'npm'), '#!/bin/sh\necho "npm $*"\n', { mode: 0o755 });
    const dockerfile = withDevPrune('RUN npm run build\n', devDeps);
    const step = dockerfile.slice(dockerfile.indexOf('RUN printf') + 4).trim();
    return execFileSync('sh', ['-c', step], { cwd: dir, env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}` }, encoding: 'utf8' });
  }

  it.each([
    ['a Turbopack external', ['mongoose'], 'b.exports=a.x("mongoose-8b99e611e7552af3",()=>require("mongoose-8b99e611e7552af3"))', 'require("mongoose-'],
    ['a webpack external of a scoped package with a dot', ['@acme/db.client'], 'module.exports = require("@acme/db.client/pool");', 'require("@acme/db.client/'],
    ['a dynamic import', ['pg'], "await import('pg')", "import('pg'"],
  ])('keeps dev packages for %s', (_, devDeps, code, found) => {
    const out = runStep(devDeps, { '.next/server/chunks/a.js': code });
    expect(out).toContain(`Kept dev packages: the built server code loads one while running (${found}`);
    expect(out).not.toContain('npm prune');
  });

  it.each([
    ['a dot that would match any character as a regex', ['a.b'], { '.next/server/a.js': 'require("axb")' }],
    ['an import that only a source map holds', ['pg'], { '.next/server/a.js': 'x', '.next/server/a.js.map': '{"sourcesContent":["import pg from \\"pg\\"; require(\\"pg\\")"]}' }],
  ])('prunes despite %s', (_, devDeps, files) => {
    expect(runStep(devDeps, files)).toBe('npm prune --omit=dev\nSlim image: dev packages left out. If the app needs one while running, set KEEP_DEV_PACKAGES=1 under Env Vars.\n');
  });

  it('keeps dev packages when the build made no .next/server', () => {
    expect(runStep(['pg'], {})).toBe('Kept dev packages: the build made no .next/server to check.\n');
  });
});
