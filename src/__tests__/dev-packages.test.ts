import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { missingDevPackage, planDevPrune } from '@/services/docker/dev-packages';
import { DOCKERFILE_TEMPLATES, withDevPrune } from '@/services/docker/dockerfile.templates';

function repo(files: Record<string, string | object>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-packages-'));
  for (const [name, content] of Object.entries(files)) {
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
  it('prunes a plain Next.js app and says how to opt out', async () => {
    const plan = await planDevPrune(repo({ 'package.json': pkg(), 'next.config.mjs': 'export default { reactStrictMode: true };' }), {});
    expect(plan).toEqual({
      prune: true,
      message: 'Slim image: 3 dev packages left out of the final image. If the app needs one while running, set KEEP_DEV_PACKAGES=1 under Env Vars.',
      devDeps: ['typescript', 'eslint', '@types/react'],
    });
  });

  it.each([
    ['next.config.ts needs typescript', { 'next.config.ts': 'const c = {}; export default c;' }, 'next.config.ts needs typescript when the app starts'],
    ['a config that loads a dev package', { 'next.config.js': "const withBA = require('@next/bundle-analyzer')({});" }, 'next.config.js loads @next/bundle-analyzer'],
    ['a pnpm project', { 'pnpm-lock.yaml': '' }, 'only npm projects are slimmed for now'],
    ['a yarn project', { 'yarn.lock': '' }, 'only npm projects are slimmed for now'],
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

describe('missingDevPackage', () => {
  const devDeps = ['typescript', 'dotenv', '@scope/tool'];

  it.each([
    ["Error: Cannot find module 'typescript'", 'typescript'],
    ["Error: Cannot find module 'dotenv/config'\nRequire stack: ...", 'dotenv'],
    ["Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@scope/tool' imported from /app/server.mjs", '@scope/tool'],
  ])('names the dev package in %j', (output, name) => {
    expect(missingDevPackage(output, devDeps)).toBe(name);
  });

  it.each([
    ['Error: listen EADDRINUSE: address already in use :::3000'],
    ["Error: Cannot find module 'left-pad'"],
    ["Error: Cannot find module './lib/db'"],
    ['The app did not start listening on 0.0.0.0:3000 within 90s.'],
  ])('names none for %j, so the deploy fails as before', (output) => {
    expect(missingDevPackage(output, devDeps)).toBeNull();
  });
});

describe('withDevPrune', () => {
  it('prunes right after the Next.js build, before the runner copies node_modules', () => {
    const dockerfile = withDevPrune(DOCKERFILE_TEMPLATES.NEXTJS);
    expect(dockerfile).toContain('RUN npm run build\nRUN npm prune --omit=dev\nRUN mkdir -p /app/public');
    expect(dockerfile.indexOf('npm prune')).toBeLessThan(dockerfile.indexOf('COPY --from=builder --chown=node:node /app/node_modules'));
    expect(DOCKERFILE_TEMPLATES.NEXTJS).not.toContain('npm prune');
  });
});
