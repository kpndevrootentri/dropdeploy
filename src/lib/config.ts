import { z } from 'zod';
import * as path from 'path';
import * as os from 'os';

const defaultBaseDir = path.join(os.homedir(), '.dropdeploy');

/**
 * Env booleans. NOTE: `z.coerce.boolean()` is wrong for env vars — it applies
 * JS truthiness, so the string "false" coerces to `true` and a kill-switch can
 * never be switched off. Only an explicit truthy token enables a flag.
 */
const envBool = (defaultValue: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? defaultValue : ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase())));

/** An optional integer env var; unset, empty or blank means the default (z.coerce would turn "" or " " into 0). */
const envInt = (min: number, defaultValue: number) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.coerce.number().int().min(min).default(defaultValue));

/** An optional URL env var; empty counts as unset. */
const optionalUrl = z.preprocess((v) => (v === '' ? undefined : v), z.string().url().optional());

const envSchema = z.object({
  DATABASE_URL: z.string().url(),
  REDIS_HOST: z.string().default('localhost'),
  REDIS_PORT: z.string().transform(Number).prefault('6379'),
  REDIS_PASSWORD: z.string().optional(),
  // HS256 tokens signed with a short secret can be brute-forced offline from
  // any single token, which would let anyone mint an admin session. 24 is a
  // floor against the obviously weak ("secret", "changeme"); generate a real
  // one with `openssl rand -hex 32` (64 characters).
  JWT_SECRET: z.string().min(24, 'JWT_SECRET must be at least 24 characters (use: openssl rand -hex 32)').optional(),
  JWT_EXPIRES_IN: z.string().default('7d'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  NEXT_PUBLIC_APP_URL: z.string().url().optional(),
  BASE_DOMAIN: z.string().min(1),
  NEXT_PUBLIC_BASE_DOMAIN: z.string().min(1),
  ENV_ENCRYPTION_KEY: z.string().length(64, 'Must be a 64-char hex string (32 bytes)'),
  DOCKER_SOCKET: z.string().optional(),
  PROJECTS_DIR: z.string().default(path.join(defaultBaseDir, 'projects')),
  STATIC_SERVE_DIR: z.string().default(path.join(defaultBaseDir, 'static-sites')),
  // The last few uploaded files of each upload project, kept for rollback.
  // Defaults to `uploads/` next to STATIC_SERVE_DIR (see getConfig).
  UPLOADS_DIR: z.string().optional(),
  // A country .mmdb file for visitor analytics; countries stay empty without it.
  GEOIP_DB_PATH: z.string().optional(),
  DOCKER_DATA_DIR: z.string().default(path.join(defaultBaseDir, 'docker')),
  // Builds the worker runs at once; the rest wait in the queue. Concurrency
  // times BUILD_CPUS/BUILD_MEMORY_MB must fit the host, so raise it only on a big one.
  BULLMQ_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(2),
  BULLMQ_JOB_TIMEOUT_MS: z.coerce.number().int().min(60_000).default(15 * 60 * 1000),
  // Per-build limits. Builds run arbitrary install/build scripts, and up to
  // BULLMQ_CONCURRENCY of them at once, on the host that also runs Postgres
  // and the proxy for every site — unbounded, one build can OOM them all.
  // Next.js builds are capped at a 2 GB heap, so leave headroom above that.
  BUILD_MEMORY_MB: z.coerce.number().int().min(512).default(3072),
  BUILD_CPUS: z.coerce.number().min(0.5).default(2),
  // BuildKit builds, with a package cache per project: `*` or comma-separated
  // project slugs. Unset means the classic builder for every project. The
  // daemon runs BuildKit's RUN steps without BUILD_MEMORY_MB/BUILD_CPUS.
  BUILDKIT_PROJECTS: z.string().optional(),
  // The build cache is trimmed to this after each BuildKit build.
  BUILD_CACHE_MAX_MB: z.coerce.number().int().min(512).default(4096),
  // How long a new container gets to start listening before the deploy fails
  // and the previous deployment stays live.
  CONTAINER_READY_TIMEOUT_MS: z.coerce.number().int().min(5_000).default(90_000),
  // Git deploys over these fail. Every site shares one disk: a repo of videos,
  // kept as a clone and in up to three images, or a million tiny files
  // (inodes) can fill it and take every site down.
  MAX_REPO_SIZE_MB: z.coerce.number().int().min(1).default(300),
  MAX_REPO_FILES: z.coerce.number().int().min(1).default(50_000),
  MAX_IMAGE_SIZE_MB: z.coerce.number().int().min(1).default(2048),
  // Next.js images leave devDependencies out when the built app shows no runtime use of them (dev-packages.ts). Off: every build keeps them.
  SLIM_NEXT_IMAGES: envBool(true),
  // The worker emails the admins when a disk it checks has this percent of its
  // space or inodes used. A full disk stops Postgres and every site.
  DISK_ALERT_PERCENT: z.coerce.number().int().min(1).max(100).default(85),
  CONTRIBUTOR_EMAIL: z.string().email().optional(),
  CONTRIBUTOR_PASSWORD: z.string().min(8).optional(),
  // Comma-separated list of blocked package names (npm, pip, etc.)
  // e.g. "malicious-pkg,evil-lib,badware"
  BLOCKED_PACKAGES: z.string().optional(),
  // Comma-separated names exempted from the built-in blocklist. Several entries
  // (colors, faker, ua-parser-js, …) are legitimate packages listed because
  // specific versions were once compromised; allow them here when needed.
  ALLOWED_PACKAGES: z.string().optional(),
  // Logging level: error | warn | info | http | verbose | debug | silly
  LOG_LEVEL: z.enum(['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly']).default('info'),
  // OAuth — GitHub and GitLab (all optional; feature disabled when absent)
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  GITLAB_CLIENT_ID: z.string().optional(),
  GITLAB_CLIENT_SECRET: z.string().optional(),
  APP_URL: z.string().url().optional(),
  // Invite and password-reset emails, sent through the Amazon SES API from
  // noreply@entrify.site. Off while unset; admins still get a copyable link either
  // way. No keys: the SDK uses the server's IAM role. Empty counts as unset.
  SES_REGION: z.union([z.literal(''), z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/, 'SES_REGION must be an AWS region like ap-south-1')]).optional(),

  // Self-service sign-up. Off by default: accounts are created by admins, and
  // emails are never verified, so with this on anyone can register
  // `x@<your-domain>` and pass every project's email-domain access grant.
  ALLOW_PUBLIC_REGISTRATION: envBool(false),

  // ── Custom domains ───────────────────────────────────────────────────────
  // Master switch for the whole feature. When false the API rejects domain
  // mutations, the proxy never attempts host resolution, and the Caddy "ask"
  // endpoint refuses every issuance. This is the rollback lever.
  CUSTOM_DOMAINS_ENABLED: envBool(false),
  // Independent kill-switch for certificate issuance only. Lets you keep
  // routing for already-ACTIVE domains while stopping all new ACME orders.
  TLS_CHECK_ENABLED: envBool(false),
  // A-record target shown to users for apex domains.
  PLATFORM_INGRESS_IP: z.string().optional(),
  // Where the worker reaches the TLS edge to trigger certificate issuance.
  // Caddy runs with host networking, so loopback.
  EDGE_TLS_ADDRESS: z.string().default('127.0.0.1:443'),
  // CNAME target shown to users for sub-domains, e.g. "ingress.entrify.site".
  CUSTOM_DOMAIN_CNAME_TARGET: z.string().optional(),
  // Shared secret the edge sends to /api/internal/tls-check. When set, the
  // endpoint requires it; the edge is the only party that should hold it.
  INTERNAL_EDGE_TOKEN: z.string().min(16).optional(),
  // Comma-separated hostnames that may never be claimed as custom domains.
  CUSTOM_DOMAIN_DENYLIST: z.string().optional(),
  // Comma-separated extra hostnames that belong to the platform itself
  // (monitoring aliases, staging CNAMEs, health checks that connect by name).
  // Without these the proxy 404s any named host it does not recognise once
  // custom domains are enabled.
  PLATFORM_EXTRA_HOSTS: z.string().optional(),
  // GB (2^30 bytes) each tenant site may serve per UTC day; past it the site
  // answers 429 until midnight UTC. Every tenant byte leaves through this one
  // server, and outbound traffic is billed. 0 turns the cap off.
  SITE_BANDWIDTH_GB_PER_DAY: envInt(0, 5),

  // ── Databases (shared PocketBase) ────────────────────────────────────────
  // Off unless all four are set. POCKETBASE_URL is where this server reaches
  // the admin API; POCKETBASE_PUBLIC_URL is the address students' apps use.
  POCKETBASE_URL: optionalUrl,
  POCKETBASE_PUBLIC_URL: optionalUrl,
  POCKETBASE_SUPERUSER_EMAIL: z.preprocess((v) => (v === '' ? undefined : v), z.string().email().optional()),
  POCKETBASE_SUPERUSER_PASSWORD: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  // Comma-separated emails that may use databases; unset lets every user in.
  POCKETBASE_ALLOWED_EMAILS: z.string().optional(),
});

/**
 * Prisma pool and query limits, applied to DATABASE_URL by src/lib/prisma.ts
 * (see docs/deployment.md). Parsed apart from envSchema so that importing the
 * client never needs the rest of the env. Every process (the web app and each
 * worker) has its own pool of DB_CONNECTION_LIMIT connections.
 */
const dbEnvSchema = z.object({
  DB_CONNECTION_LIMIT: envInt(1, 10),
  // How long a query waits for a free pooled connection before failing. 0 waits forever.
  DB_POOL_TIMEOUT_SECONDS: envInt(0, 10),
  // Postgres cancels any statement that runs longer. 0 turns the limit off.
  DB_STATEMENT_TIMEOUT_MS: envInt(0, 30_000),
});

export type DbConfig = z.infer<typeof dbEnvSchema>;

export function getDbConfig(): DbConfig {
  const parsed = dbEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(`Invalid env: ${parsed.error.message}`);
  }
  return parsed.data;
}

type Env = z.infer<typeof envSchema> & { UPLOADS_DIR: string };

let config: Env | null = null;

/**
 * Validated environment config. Call after env is loaded.
 * In development, missing JWT_SECRET is allowed.
 */
export function getConfig(): Env {
  if (config) return config;
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(`Invalid env: ${parsed.error.message}`);
  }
  // Beside static-sites rather than under the home directory: the web app and
  // the worker run as different users, and both must find the same files.
  config = {
    ...parsed.data,
    UPLOADS_DIR: parsed.data.UPLOADS_DIR || path.join(path.dirname(parsed.data.STATIC_SERVE_DIR), 'uploads'),
  };
  return config;
}

export const isDevelopment = (): boolean => getConfig().NODE_ENV === 'development';
export const isProduction = (): boolean => getConfig().NODE_ENV === 'production';
export const isTest = (): boolean => getConfig().NODE_ENV === 'test';
