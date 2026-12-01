/**
 * Gives every project's live container the hard CPU cap for its project type
 * (Docker's NanoCpus), in place and without a restart. Containers started from
 * now on get it at start; this covers the ones already running, without the
 * rebuild of every site a redeploy would take. Safe to re-run.
 *
 * Without --yes it only lists the containers it would update.
 *
 * Usage (on the server, in the app directory, as the deploy user that runs
 * the worker, which has Docker access):
 *   npx tsx scripts/apply-cpu-caps.ts          # preview
 *   npx tsx scripts/apply-cpu-caps.ts --yes    # apply the caps
 */

export {}; // A module, so its main() does not clash with other scripts' in the type-check.

// Like dotenv: read .env if present, never overriding variables already set.
try {
  process.loadEnvFile();
} catch {
  // No .env; rely on the environment.
}

async function main(): Promise<void> {
  // Imported only after .env is loaded: these modules read config.
  const { prisma } = await import('@/lib/prisma');
  const { dockerService, liveContainerName } = await import('@/services/docker');
  const { PLATFORM_RESOURCE_SLUGS } = await import('@/lib/reserved-slugs');
  const confirmed = process.argv.includes('--yes');

  const projects = await prisma.project.findMany({ select: { slug: true, type: true }, orderBy: { slug: 'asc' } });
  const live: { name: string; type: string }[] = [];
  for (const { slug, type } of projects) {
    const name = liveContainerName(slug);
    // The platform's own container, not this project's (see PLATFORM_RESOURCE_SLUGS).
    if (PLATFORM_RESOURCE_SLUGS.includes(slug)) {
      console.log(`  skip  ${name}: reserved slug`);
      continue;
    }
    const info = await dockerService.getContainerInfo(name);
    if (!info) continue;
    live.push({ name, type });
    console.log(`  cap   ${name} (${type}, ${info.status})`);
  }
  console.log(`${live.length} live container(s)`);
  if (!confirmed) {
    console.log('Preview only. Re-run with --yes to apply the caps.');
    return;
  }

  let failed = 0;
  for (const { name, type } of live) {
    try {
      await dockerService.applyCpuCap(name, type);
    } catch (err) {
      failed++;
      console.error(`  FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log(`${live.length - failed}/${live.length} capped`);
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  // Prisma keeps its connection open otherwise.
  .finally(() => process.exit());
