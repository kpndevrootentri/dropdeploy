/**
 * Rebuilds every repository project from its latest commit, the same as the
 * admin panel's "Redeploy all", without logging in: it reads the database and
 * queue settings from the production .env.
 *
 * Without --yes it only lists what would be rebuilt and what is skipped, and why.
 * Deploys go through the normal queue, so the worker builds a few at a time.
 *
 * --only limits the run to the named project slugs; the same skip rules apply.
 * An unknown slug aborts before anything is queued.
 *
 * Usage (on the server, in the app directory):
 *   npx tsx scripts/redeploy-all.ts                        # preview
 *   npx tsx scripts/redeploy-all.ts --yes                  # queue the rebuilds
 *   npx tsx scripts/redeploy-all.ts --only site-a,site-b   # preview just these
 *   npx tsx scripts/redeploy-all.ts --only site-a,site-b --yes
 */

import { parseArgs } from 'node:util';

const usage = 'Usage: npx tsx scripts/redeploy-all.ts [--only <slug,slug,...>] [--yes]';
let args: { yes?: boolean; only?: string };
try {
  // Strict, so a mistyped flag or a stray slug fails instead of widening the run to every project.
  args = parseArgs({ options: { yes: { type: 'boolean' }, only: { type: 'string' } }, strict: true }).values;
} catch (err) {
  console.error(`${(err as Error).message}\n${usage}`);
  process.exit(1);
}

// Like dotenv: read .env if present, never overriding variables already set.
try {
  process.loadEnvFile();
} catch {
  // No .env; rely on the environment.
}

async function main(): Promise<void> {
  // Imported only after .env is loaded: these modules read config.
  const { adminService } = await import('@/services/admin');
  const { prisma } = await import('@/lib/prisma');
  const confirmed = args.yes === true;

  let projectIds: string[] | undefined;
  if (args.only !== undefined) {
    const slugs = args.only.split(',').map((slug) => slug.trim()).filter(Boolean);
    if (slugs.length === 0) {
      console.error(usage);
      process.exit(1);
    }
    const found = await prisma.project.findMany({ where: { slug: { in: slugs } }, select: { id: true, slug: true } });
    const unknown = slugs.filter((slug) => !found.some((project) => project.slug === slug));
    // Abort rather than rebuild the rest: a typo means the list is not what the operator meant.
    if (unknown.length > 0) {
      console.error(`No project with slug: ${unknown.join(', ')}. Nothing queued.`);
      process.exit(1);
    }
    projectIds = found.map((project) => project.id);
  }

  const plan = await adminService.redeployAll({ projectIds }, true);
  for (const p of plan.skipped) console.log(`  skip  ${p.name}: ${p.reason}`);
  for (const p of plan.eligible) console.log(`  build ${p.name} (${p.ownerEmail})`);
  console.log(`${plan.eligible.length} to rebuild, ${plan.skipped.length} skipped, ${plan.concurrency} at a time`);
  if (!confirmed) {
    console.log('Preview only. Re-run with --yes to queue the rebuilds.');
    return;
  }

  // Only the projects just listed, so nothing that became eligible in between is rebuilt.
  const run = await adminService.redeployAll({ projectIds: plan.eligible.map((p) => p.id) }, false);
  const failed = (run.results ?? []).filter((r) => r.outcome === 'failed');
  for (const r of failed) console.error(`  FAIL  ${r.name}: ${r.error}`);
  console.log(`${(run.results ?? []).length - failed.length} queued. Follow the builds with: pm2 logs dropdeploy-worker`);
  if (failed.length > 0) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  // The queue keeps a Redis connection open; every job is already written by now.
  .finally(() => process.exit());
