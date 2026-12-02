// The first import of every process Next.js doesn't start (the workers and scripts/): modules
// such as src/lib/redis.ts and src/lib/prisma.ts read the environment when they load.
// Like dotenv: read .env if present, never overriding variables already set.
try {
  process.loadEnvFile();
} catch (err) {
  // No .env: rely on the environment. An unreadable one must not be skipped silently.
  if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
}

export {};
