import * as fs from 'fs';
import * as path from 'path';

/** Whether a Next.js build leaves its devDependencies out of the final image, and the line that says why. */
export interface DevPrunePlan {
  prune: boolean;
  message: string;
  devDeps: string[];
}

const NEXT_CONFIGS = ['next.config.js', 'next.config.mjs', 'next.config.cjs', 'next.config.ts', 'next.config.mts'];
const TS_CONFIGS = new Set(['next.config.ts', 'next.config.mts']);
const KEEP_ENV = 'KEEP_DEV_PACKAGES';
const TRUTHY = ['1', 'true', 'yes', 'on'];

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const readIfExists = (file: string): Promise<string | null> => fs.promises.readFile(file, 'utf8').catch(() => null);

/**
 * Decides, from the repo's own files, whether dev packages can go. They stay when the app visibly
 * needs one while running: next.config.ts (typescript), or a dev package named in next.config.* or
 * the start script. Returns null when there is nothing to decide (no package.json, no devDependencies).
 *
 * @example
 * // package.json: { scripts: { start: 'prisma migrate deploy && next start' }, devDependencies: { prisma: '5' } }
 * await planDevPrune(dir, {}) // → { prune: false, message: 'Kept dev packages: the start script runs prisma …', … }
 */
export async function planDevPrune(workDir: string, env: Record<string, string>): Promise<DevPrunePlan | null> {
  const raw = await readIfExists(path.join(workDir, 'package.json'));
  if (raw === null) return null;
  let pkg: { scripts?: Record<string, unknown>; devDependencies?: Record<string, unknown> };
  try {
    pkg = JSON.parse(raw);
  } catch {
    return null; // npm itself fails the build on a broken package.json, with a clearer message
  }
  const devDeps = Object.keys(pkg.devDependencies ?? {});
  if (devDeps.length === 0) return null;
  const keep = (why: string): DevPrunePlan => ({ prune: false, message: `Kept dev packages: ${why}.`, devDeps });

  // The template installs with pnpm or yarn when their lockfile is there; only npm's prune is wired up.
  if (fs.existsSync(path.join(workDir, 'pnpm-lock.yaml')) || fs.existsSync(path.join(workDir, 'yarn.lock'))) {
    return keep('only npm projects are slimmed for now');
  }
  if (TRUTHY.includes((env[KEEP_ENV] ?? '').trim().toLowerCase())) return keep(`${KEEP_ENV} is set`);

  for (const name of NEXT_CONFIGS) {
    const text = await readIfExists(path.join(workDir, name));
    if (text === null) continue;
    if (TS_CONFIGS.has(name) && devDeps.includes('typescript')) return keep(`${name} needs typescript when the app starts`);
    // An import or require of a dev package, by its exact quoted name or a path inside it.
    const used = devDeps.find((dep) => new RegExp(`['"\`]${escapeRegExp(dep)}(/[^'"\`]*)?['"\`]`).test(text));
    if (used) return keep(`${name} loads ${used}`);
  }

  const start = typeof pkg.scripts?.start === 'string' ? pkg.scripts.start : '';
  // A dev package's command in the start script, such as prisma, tsx or ts-node.
  const runs = devDeps.find((dep) => {
    const bin = dep.startsWith('@') ? dep.split('/')[1] : dep;
    return new RegExp(`(^|[\\s;&|(])${escapeRegExp(bin)}($|[\\s;&|)])`).test(start);
  });
  if (runs) return keep(`the start script runs ${runs}`);

  return {
    prune: true,
    message: `Slim image: ${devDeps.length} dev package${devDeps.length === 1 ? '' : 's'} left out of the final image. If the app needs one while running, set ${KEEP_ENV}=1 under Env Vars.`,
    devDeps,
  };
}

const MISSING_MODULE = /Cannot find (?:module|package) '([^']+)'/g;

/**
 * The dev package a crashed app's output says is missing, or null.
 *
 * @example
 * missingDevPackage("Error: Cannot find module 'dotenv/config'", ['dotenv']) // → 'dotenv'
 */
export function missingDevPackage(output: string, devDeps: string[]): string | null {
  for (const [, specifier] of output.matchAll(MISSING_MODULE)) {
    if (specifier.startsWith('.') || specifier.startsWith('/')) continue; // the app's own file, not a package
    const parts = specifier.split('/');
    const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
    if (devDeps.includes(name)) return name;
  }
  return null;
}
