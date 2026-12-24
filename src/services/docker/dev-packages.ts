import * as fs from 'fs';
import * as path from 'path';

/** Whether a Next.js build may leave its devDependencies out of the final image, and the line that says why. */
export interface DevPrunePlan {
  /** True: the image build prunes, unless the built server code loads a dev package (see withDevPrune). */
  prune: boolean;
  message: string;
  devDeps: string[];
  /** Each dev package's command names (its bins), mapped to the package. */
  commands: Map<string, string>;
  /** The packages under dependencies, which a prune never removes. */
  dependencies: Set<string>;
}

const NEXT_CONFIGS = ['next.config.ts', 'next.config.mts'];
const SERVER_FILES = ['server.js', 'server.mjs', 'server.cjs', 'server.ts', 'server.mts'].flatMap((f) => [f, `src/${f}`]);
// A plain npm package name: no quotes or shell characters, so it is safe inside withDevPrune's quoted shell words.
const NPM_NAME = /^(@[a-z0-9~][\w.~-]*\/)?[a-z0-9~][\w.~-]*$/i;
// Packages whose bins are not named after the package; anything installed in workDir reports its own.
const KNOWN_BINS: Record<string, string[]> = {
  'dotenv-cli': ['dotenv'],
  'npm-run-all': ['npm-run-all', 'run-p', 'run-s'],
  'npm-run-all2': ['npm-run-all', 'run-p', 'run-s'],
};
const KEEP_ENV = 'KEEP_DEV_PACKAGES';
const TRUTHY = ['1', 'true', 'yes', 'on'];
// npm run x, npm-run-all x y, run-s x y, run-p x y: the scripts another script starts.
const RUNS_SCRIPTS = /\b(?:npm\s+run(?:-script)?|npm-run-all2?|run-[sp])((?:[ \t]+[^\s;&|]+)+)/g;

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const readIfExists = (file: string): Promise<string | null> => fs.promises.readFile(file, 'utf8').catch(() => null);

/** `@scope/pkg/sub` → `@scope/pkg`, `pkg/sub` → `pkg`. */
const packageOf = (specifier: string): string =>
  specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');

/** Command names of each dev package: its real bins when node_modules has it, else its name and known bins. */
async function devCommands(workDir: string, devDeps: string[]): Promise<Map<string, string>> {
  const commands = new Map<string, string>();
  // Type packages have no commands; @types/node would otherwise make `node` one.
  for (const dep of devDeps.filter((d) => !d.startsWith('@types/'))) {
    let bin: unknown;
    if (!dep.includes('..')) {
      try {
        bin = JSON.parse((await readIfExists(path.join(workDir, 'node_modules', dep, 'package.json'))) ?? '{}').bin;
      } catch { /* unreadable: the fallback names below still apply */ }
    }
    const unscoped = dep.split('/').pop() ?? dep;
    const bins = typeof bin === 'string' ? [unscoped] : bin && typeof bin === 'object' ? Object.keys(bin) : [];
    for (const name of new Set([unscoped, ...(KNOWN_BINS[dep] ?? []), ...bins])) commands.set(name, dep);
  }
  return commands;
}

/**
 * Decides, from the repo's own files, whether the image build may drop dev packages.
 *
 * The real check runs after `npm run build`, inside the image build (withDevPrune): dev packages
 * stay when the built server code loads one. Before the build, only what that check cannot see
 * keeps them: no package-lock.json, pnpm or yarn, workspaces, a custom server, KEEP_DEV_PACKAGES,
 * next.config.ts on Next before 15, or a start script (or its pre/post or the scripts it runs)
 * that calls a dev package's command. Returns null when there is nothing to decide (no
 * package.json, no devDependencies).
 *
 * @example
 * // package.json: { scripts: { start: 'prisma migrate deploy && next start' }, devDependencies: { prisma: '5' } }
 * await planDevPrune(dir, {}) // → { prune: false, message: 'Kept dev packages: the start script runs prisma.', … }
 */
export async function planDevPrune(workDir: string, env: Record<string, string>): Promise<DevPrunePlan | null> {
  const raw = await readIfExists(path.join(workDir, 'package.json'));
  if (raw === null) return null;
  let pkg: {
    scripts?: Record<string, unknown>;
    dependencies?: Record<string, unknown>;
    devDependencies?: Record<string, unknown>;
    workspaces?: unknown;
  };
  try {
    pkg = JSON.parse(raw);
  } catch {
    return null; // npm itself fails the build on a broken package.json, with a clearer message
  }
  const devDeps = Object.keys(pkg.devDependencies ?? {});
  if (devDeps.length === 0) return null;
  const commands = await devCommands(workDir, devDeps);
  const dependencies = new Set(Object.keys(pkg.dependencies ?? {}));
  const keep = (why: string): DevPrunePlan => ({ prune: false, message: `Kept dev packages: ${why}.`, devDeps, commands, dependencies });
  const exists = (file: string): boolean => fs.existsSync(path.join(workDir, file));

  // The template installs with pnpm or yarn when their lockfile is there; only npm's prune is wired up.
  if (exists('pnpm-lock.yaml') || exists('yarn.lock')) return keep('only npm projects are slimmed for now');
  // Without a lockfile npm install resolves afresh, so the prune saves little and can surprise.
  if (!exists('package-lock.json')) return keep('no package-lock.json');
  if (TRUTHY.includes((env[KEEP_ENV] ?? '').trim().toLowerCase())) return keep(`${KEEP_ENV} is set`);
  if (pkg.workspaces) return keep('package.json has workspaces');
  const server = SERVER_FILES.find(exists);
  if (server) return keep(`${server} is a custom server`);
  const oddName = devDeps.find((dep) => !NPM_NAME.test(dep));
  if (oddName) return keep(`"${oddName.slice(0, 60)}" is not a plain npm package name`);

  // Next 15+ loads next.config.ts itself; earlier versions, or a version we cannot read, need typescript.
  const nextMajor = Number(/\d+/.exec(String(pkg.dependencies?.next ?? ''))?.[0]);
  const tsConfig = NEXT_CONFIGS.find(exists);
  if (tsConfig && devDeps.includes('typescript') && !(nextMajor >= 15)) return keep(`${tsConfig} needs typescript when the app starts`);

  const scripts = pkg.scripts ?? {};
  const script = (name: string): string => (typeof scripts[name] === 'string' ? (scripts[name] as string) : '');
  const checked = new Set(['start', 'prestart', 'poststart']);
  for (const [, args] of script('start').matchAll(RUNS_SCRIPTS)) {
    for (const arg of args.trim().split(/\s+/).filter((a) => !a.startsWith('-'))) {
      const glob = new RegExp(`^${arg.split('*').map(escapeRegExp).join('.*')}$`);
      Object.keys(scripts).filter((name) => glob.test(name)).forEach((name) => checked.add(name));
    }
  }
  for (const name of checked) {
    // A dev package's command, such as prisma, tsx or ts-node.
    const cmd = [...commands.keys()].find((c) => new RegExp(`(^|[\\s;&|(/])${escapeRegExp(c)}($|[\\s;&|)])`).test(script(name)));
    if (cmd) return keep(`the ${name} script runs ${commands.get(cmd)}`);
  }

  return { prune: true, message: 'Dev packages: checked after the build.', devDeps, commands, dependencies };
}

/** Logged when a deploy goes live with dev packages it needed; the next deploy finds it and builds full straight away. */
export const DEV_PACKAGES_NEEDED = 'Dev packages kept: this app loads one while running, so later deploys keep them too.';

const MISSING_MODULE = /Cannot find (?:module|package) '([^']+)'/g;
const MISSING_COMMAND = /([\w.@/-]+): (?:command )?not found/g;

/**
 * The package a crashed slim app's output says is missing, or null: a package that could not be
 * loaded and is not under dependencies (the prune never removes those, so it can drop a dev package
 * or an undeclared one a dev package brought in), or a dev package whose command the shell could not find.
 *
 * @example
 * missingPackage("Error: Cannot find module 'dotenv/config'", new Map(), new Set()) // → 'dotenv'
 * missingPackage('sh: 1: prisma: not found', new Map([['prisma', 'prisma']]), new Set()) // → 'prisma'
 */
export function missingPackage(output: string, commands: Map<string, string>, dependencies: Set<string>): string | null {
  for (const [, specifier] of output.matchAll(MISSING_MODULE)) {
    // The app's own file, or a Node built-in, is not a package.
    if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:')) continue;
    if (!dependencies.has(packageOf(specifier))) return packageOf(specifier);
  }
  for (const [, cmd] of output.matchAll(MISSING_COMMAND)) {
    const pkg = commands.get(path.posix.basename(cmd));
    if (pkg) return pkg;
  }
  return null;
}
