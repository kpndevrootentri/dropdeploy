import { PrismaClient } from '@prisma/client';
import { getDbConfig } from './config';
import { buildDatabaseUrl } from './database-url';

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };

const databaseUrl = process.env.DATABASE_URL;

/**
 * Singleton Prisma client for server-side use.
 * Prevents multiple instances in development (hot reload).
 */
export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    datasourceUrl: databaseUrl ? buildDatabaseUrl(databaseUrl, getDbConfig()) : undefined,
    log: process.env.NODE_ENV === 'development' ? ['query', 'error', 'warn'] : ['error'],
  });

/**
 * First key of the two-key `pg_advisory_xact_lock(scope, hashtext(id))`, one per lock purpose.
 * Two-key locks live apart from the single-bigint ones, so these cannot collide with them.
 */
export const ADVISORY_LOCK_SCOPE = { domainQuota: 1, apiTokenQuota: 2 } as const;

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}
