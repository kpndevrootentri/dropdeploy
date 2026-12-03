import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';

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

  // ponytail: one deleteMany; batch it if proxy_hits grows to tens of millions of rows.
  async deleteOlderThan(cutoff: Date): Promise<number> {
    const { count } = await prisma.proxyHit.deleteMany({ where: { createdAt: { lt: cutoff } } });
    return count;
  }
}

export const proxyHitRepository = new ProxyHitRepository();
