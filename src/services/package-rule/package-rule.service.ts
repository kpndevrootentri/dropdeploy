import type { PackageRule } from '@prisma/client';
import {
  BUILT_IN_PACKAGE_GROUPS,
  effectiveBlocklist,
  normalizePackageName,
  NORMALIZED_BUILT_IN_PACKAGES as BUILT_IN,
  parsePackageList,
  type PackageEcosystem,
} from '@/lib/blocked-packages';
import { getConfig } from '@/lib/config';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import { createLogger } from '@/lib/logger';
import { adminActionRepository, type IAdminActionRepository } from '@/repositories/admin-action.repository';
import { packageRuleRepository, type IPackageRuleRepository } from '@/repositories/package-rule.repository';
import { userRepository, type IUserRepository } from '@/repositories/user.repository';
import type { AddPackageRuleDto } from '@/validators/package-rule.validator';

const log = createLogger('package-rule-service');

type EnvLists = { BLOCKED_PACKAGES?: string; ALLOWED_PACKAGES?: string };

export interface PackageLists {
  builtIn: Readonly<Record<string, readonly string[]>>;
  rules: PackageRule[];
  /** From the server's .env: read-only on the page, and they win over it. */
  env: { blocked: string[]; allowed: string[] };
  /** Every name a build refuses now, normalized. */
  blocked: string[];
}

/** The admin Packages page: edits to the built-in blocklist, applied from the next build. */
export class PackageRuleService {
  constructor(
    private readonly repo: IPackageRuleRepository,
    private readonly users: Pick<IUserRepository, 'findById'>,
    private readonly adminActions: Pick<IAdminActionRepository, 'create'>,
    private readonly cfg: () => EnvLists = getConfig,
  ) {}

  async list(): Promise<PackageLists> {
    const rules = await this.repo.findAll();
    const { BLOCKED_PACKAGES, ALLOWED_PACKAGES } = this.cfg();
    return {
      builtIn: BUILT_IN_PACKAGE_GROUPS,
      rules,
      env: { blocked: [...parsePackageList(BLOCKED_PACKAGES)], allowed: [...parsePackageList(ALLOWED_PACKAGES)] },
      blocked: [...effectiveBlocklist({ blocked: BLOCKED_PACKAGES, allowed: ALLOWED_PACKAGES, rules })],
    };
  }

  /** Blocks any name or allows a built-in one, refusing a change that would do nothing. */
  async add(actorId: string, dto: AddPackageRuleDto): Promise<PackageRule> {
    const name = normalizePackageName(dto.name);
    const rules = await this.repo.findAll();
    const existing = rules.find((r) => r.name === name);
    const { BLOCKED_PACKAGES, ALLOWED_PACKAGES } = this.cfg();
    const blockedWith = (extra: Pick<PackageRule, 'name' | 'action'>[], ecosystem?: PackageEcosystem): boolean =>
      effectiveBlocklist({ blocked: BLOCKED_PACKAGES, allowed: ALLOWED_PACKAGES, rules: [...rules, ...extra] }, ecosystem).has(name);
    // A built-in npm-only name (such as faker) can still be blocked for Python, and the other way round.
    const blockedInBoth = blockedWith([], 'npm') && blockedWith([], 'pypi');

    // Left behind when a release dropped the name from the built-in list; it would exempt the name if it came back.
    if (existing?.action === 'ALLOW' && !BUILT_IN.has(name)) {
      throw new ConflictError(`An old allow entry for ${name} is left from when it was built in; remove it first.`);
    }
    if (dto.action === 'BLOCK') {
      if (existing?.action === 'ALLOW') throw new ConflictError(`${name} is built in and an admin allowed it. Undo the allow instead.`);
      if (existing) throw new ConflictError(`${name} is already blocked.`);
      if (blockedInBoth) throw new ConflictError(`${name} is already blocked ${BUILT_IN.has(name) ? 'by the built-in list' : 'on the server'}.`);
      if (!blockedWith([{ name, action: 'BLOCK' }])) throw new ConflictError(`The server allows ${name} (ALLOWED_PACKAGES), which wins over this page.`);
    } else {
      if (existing?.action === 'BLOCK') throw new ConflictError(`${name} was added by an admin. Remove it instead.`);
      if (existing) throw new ConflictError(`${name} is already allowed.`);
      if (!BUILT_IN.has(name)) throw new ValidationError(`Only built-in names can be allowed. ${name} is not on the built-in list.`);
      if (!blockedWith([])) throw new ConflictError(`The server already allows ${name} (ALLOWED_PACKAGES).`);
      if (blockedWith([{ name, action: 'ALLOW' }])) throw new ConflictError(`The server blocks ${name} (BLOCKED_PACKAGES), which wins over this page.`);
    }

    const actorEmail = (await this.users.findById(actorId))?.email ?? 'unknown';
    const rule = await this.repo
      .create({ name, action: dto.action, reason: dto.reason, actorId, actorEmail })
      .catch((err: { code?: string }) => {
        if (err?.code === 'P2002') throw new ConflictError(`Another admin just changed ${name}. Reload the page.`);
        throw err;
      });
    await this.record(rule, dto.action === 'BLOCK' ? 'PACKAGE_BLOCKED' : 'PACKAGE_ALLOWED', actorId, actorEmail);
    return rule;
  }

  /** Removing a block unblocks the name; removing an allow puts the built-in name back. */
  async remove(actorId: string, rawName: string): Promise<void> {
    const actorEmail = (await this.users.findById(actorId))?.email ?? 'unknown';
    const rule = await this.repo.deleteByName(normalizePackageName(rawName));
    if (!rule) throw new NotFoundError('Package entry');
    await this.record(rule, rule.action === 'BLOCK' ? 'PACKAGE_UNBLOCKED' : 'PACKAGE_ALLOW_REMOVED', actorId, actorEmail);
  }

  /** Audit entry for a change that already happened: a failed write is logged, not thrown. */
  private async record(rule: PackageRule, action: string, actorId: string, actorEmail: string): Promise<void> {
    try {
      await this.adminActions.create({
        actorId,
        actorEmail,
        action,
        targetType: 'PACKAGE',
        targetId: rule.id,
        targetLabel: rule.name,
        meta: rule.reason ? { reason: rule.reason } : undefined,
      });
    } catch (err) {
      log.error('Failed to record admin action', { action, actorId, packageName: rule.name, error: String(err) });
    }
  }
}

export const packageRuleService = new PackageRuleService(packageRuleRepository, userRepository, adminActionRepository);
