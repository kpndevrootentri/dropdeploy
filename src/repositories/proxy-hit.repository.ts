import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';

/** Rows per delete, so one statement never holds its locks on the table for long. */
export const PROXY_HIT_DELETE_BATCH = 5_000;

export interface IProxyHitRepository {
  /** One insert. Rows of a project deleted since they were recorded are skipped. */
  createMany(rows: Prisma.ProxyHitCreateManyInput[]): Promise<void>;
  /** Hits per UTC day from `sinceDay` (YYYY-MM-DD) on, for one project or all; days with no hits are left out. */
  countByDay(sinceDay: string, projectId?: string): Promise<{ date: string; count: number }[]>;
  countOlderThan(cutoff: Date): Promise<number>;
  deleteOlderThan(cutoff: Date): Promise<number>;
}

export class ProxyHitRepository implements IProxyHitRepository {
  async createMany(rows: Prisma.ProxyHitCreateManyInput[]): Promise<void> {
    try {
      await prisma.proxyHit.createMany({ data: rows });
    } catch (err) {
      // P2003: a project deleted while its rows waited fails the whole insert, so keep the other projects' rows.
      if ((err as { code?: string })?.code !== 'P2003') throw err;
      const ids = [...new Set(rows.map((row) => row.projectId))];
      const live = new Set(
        (await prisma.project.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((p) => p.id),
      );
      await prisma.proxyHit.createMany({ data: rows.filter((row) => live.has(row.projectId)) });
    }
  }

  // Grouped in SQL: hits grow with tenant traffic, so loading each row would not scale.
  // created_at is a UTC timestamp without time zone, so to_char yields the UTC day.
  // The cutoff is a day string cast to timestamp: Prisma binds a JS Date as timestamptz,
  // which would shift the comparison by the DB session's TimeZone.
  async countByDay(sinceDay: string, projectId?: string): Promise<{ date: string; count: number }[]> {
    return prisma.$queryRaw<{ date: string; count: number }[]>`
      SELECT to_char(created_at, 'YYYY-MM-DD') AS date, COUNT(*)::int AS count
      FROM proxy_hits
      WHERE created_at >= ${sinceDay}::timestamp
        ${projectId === undefined ? Prisma.empty : Prisma.sql`AND project_id = ${projectId}`}
      GROUP BY 1`;
  }

  async countOlderThan(cutoff: Date): Promise<number> {
    return prisma.proxyHit.count({ where: { createdAt: { lt: cutoff } } });
  }

  /** Deletes in batches of PROXY_HIT_DELETE_BATCH until none older than the cutoff remain; returns the total. */
  async deleteOlderThan(cutoff: Date): Promise<number> {
    let total = 0;
    for (;;) {
      const rows = await prisma.proxyHit.findMany({
        where: { createdAt: { lt: cutoff } },
        // Oldest first walks the createdAt index, so each batch skips rows earlier batches deleted.
        orderBy: { createdAt: 'asc' },
        select: { id: true },
        take: PROXY_HIT_DELETE_BATCH,
      });
      if (rows.length > 0) {
        total += (await prisma.proxyHit.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } })).count;
      }
      if (rows.length < PROXY_HIT_DELETE_BATCH) return total;
    }
  }
}

export const proxyHitRepository = new ProxyHitRepository();
