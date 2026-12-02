import type { PackageRule, PackageRuleAction } from '@prisma/client';
import { prisma } from '@/lib/prisma';

export interface CreatePackageRuleData {
  name: string;
  action: PackageRuleAction;
  reason: string | null;
  actorId: string;
  actorEmail: string;
}

export interface IPackageRuleRepository {
  /** Oldest first. */
  findAll(): Promise<PackageRule[]>;
  create(data: CreatePackageRuleData): Promise<PackageRule>;
  /** The removed row, or null when there was none. */
  deleteByName(name: string): Promise<PackageRule | null>;
}

export class PackageRuleRepository implements IPackageRuleRepository {
  async findAll(): Promise<PackageRule[]> {
    return prisma.packageRule.findMany({ orderBy: { createdAt: 'asc' } });
  }

  async create(data: CreatePackageRuleData): Promise<PackageRule> {
    return prisma.packageRule.create({ data });
  }

  async deleteByName(name: string): Promise<PackageRule | null> {
    // P2025: no such row, e.g. another admin removed it first.
    return prisma.packageRule.delete({ where: { name } }).catch((err: { code?: string }) => {
      if (err?.code === 'P2025') return null;
      throw err;
    });
  }
}

export const packageRuleRepository = new PackageRuleRepository();
