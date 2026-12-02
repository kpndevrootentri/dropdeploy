import type { PackageRule } from '@prisma/client';
import { effectiveBlocklist, normalizePackageName, BUILT_IN_BLOCKED_PACKAGES, BUILT_IN_PACKAGE_GROUPS, NORMALIZED_BUILT_IN_PACKAGES } from '@/lib/blocked-packages';
import { PackageRuleService } from '@/services/package-rule/package-rule.service';
import { addPackageRuleSchema } from '@/validators/package-rule.validator';
import type { IPackageRuleRepository } from '@/repositories/package-rule.repository';

const rule = (name: string, action: PackageRule['action'], reason: string | null = null): PackageRule => ({
  id: `r-${name}`, name, action, reason, actorId: 'admin', actorEmail: 'admin@entri.me', createdAt: new Date('2026-12-01T00:00:00Z'),
});

describe('effectiveBlocklist', () => {
  it('is ((built-in − admin ALLOW) ∪ admin BLOCK ∪ env BLOCKED) − env ALLOWED', () => {
    const list = effectiveBlocklist({ rules: [rule('colors', 'ALLOW'), rule('my-evil-lib', 'BLOCK')], blocked: 'env-evil', allowed: 'faker' });
    expect(list.has('event-stream')).toBe(true); // built-in
    expect(list.has('colors')).toBe(false); // admin allowed
    expect(list.has('my-evil-lib')).toBe(true); // admin blocked
    expect(list.has('env-evil')).toBe(true); // env blocked
    expect(list.has('faker')).toBe(false); // env allowed
  });

  it('lets the env lists win over the admin entries', () => {
    expect(effectiveBlocklist({ rules: [rule('colors', 'ALLOW')], blocked: 'colors' }).has('colors')).toBe(true);
    expect(effectiveBlocklist({ rules: [rule('my-evil-lib', 'BLOCK')], allowed: 'my-evil-lib' }).has('my-evil-lib')).toBe(false);
  });

  it('normalizes every source the same way', () => {
    const list = effectiveBlocklist({ rules: [rule('My_Evil.Lib', 'BLOCK')], blocked: ' Env__Evil ' });
    expect(list.has('my-evil-lib')).toBe(true);
    expect(list.has('env-evil')).toBe(true);
    expect(list.has('cross-env-js')).toBe(true); // built-in "cross-env.js"
    expect(normalizePackageName('@Scope/Some_Pkg')).toBe('@scope/some-pkg');
  });

  it('splits the built-in names by ecosystem, losing none', () => {
    const npm = effectiveBlocklist({}, 'npm');
    const pypi = effectiveBlocklist({}, 'pypi');
    expect(new Set([...npm, ...pypi])).toEqual(effectiveBlocklist());
    expect([npm.has('crypt'), npm.has('urllib'), npm.has('colors'), npm.has('libtorrent')]).toEqual([false, false, true, true]);
    expect([pypi.has('crypt'), pypi.has('urllib'), pypi.has('faker'), pypi.has('keylogger')]).toEqual([true, true, false, true]);
    const withRules = { rules: [rule('my-evil-lib', 'BLOCK'), rule('crypt', 'ALLOW')], blocked: 'env-evil' };
    expect(['my-evil-lib', 'env-evil'].every((n) => effectiveBlocklist(withRules, 'npm').has(n) && effectiveBlocklist(withRules, 'pypi').has(n))).toBe(true);
    expect(effectiveBlocklist(withRules, 'pypi').has('crypt')).toBe(false);
  });

  it('groups every built-in name under a category', () => {
    expect(new Set(Object.values(BUILT_IN_PACKAGE_GROUPS).flat())).toEqual(BUILT_IN_BLOCKED_PACKAGES);
    expect(NORMALIZED_BUILT_IN_PACKAGES.has('d3-js')).toBe(true); // "d3.js"
  });
});

describe('addPackageRuleSchema', () => {
  it('takes npm, scoped npm and PyPI names, and an empty reason as none', () => {
    expect(addPackageRuleSchema.parse({ name: ' @scope/evil-lib ', action: 'BLOCK', reason: '  ' })).toEqual({ name: '@scope/evil-lib', action: 'BLOCK', reason: null });
    expect(addPackageRuleSchema.safeParse({ name: 'Typing_Extensions', action: 'ALLOW' }).success).toBe(true);
  });

  it('refuses junk, path tricks and long reasons', () => {
    for (const name of ['', 'a b', '../etc', '@scope/', 'evil,lib', 'x'.repeat(215)]) {
      expect(addPackageRuleSchema.safeParse({ name, action: 'BLOCK' }).success).toBe(false);
    }
    expect(addPackageRuleSchema.safeParse({ name: 'ok', action: 'BLOCK', reason: 'x'.repeat(201) }).success).toBe(false);
    expect(addPackageRuleSchema.safeParse({ name: 'ok', action: 'DELETE' }).success).toBe(false);
  });
});

describe('PackageRuleService', () => {
  function setup(rules: PackageRule[] = [], env: { BLOCKED_PACKAGES?: string; ALLOWED_PACKAGES?: string } = {}) {
    const repo = {
      findAll: jest.fn(async () => rules),
      create: jest.fn(async (data: Omit<PackageRule, 'id' | 'createdAt'>) => ({ ...data, id: 'new', createdAt: new Date() })),
      deleteByName: jest.fn(async (name: string) => rules.find((r) => r.name === name) ?? null),
    };
    const audit = { create: jest.fn(async () => ({}) as never) };
    const users = { findById: async () => ({ email: 'admin@entri.me' }) as never };
    const service = new PackageRuleService(repo as IPackageRuleRepository, users, audit, () => env);
    return { service, repo, audit };
  }

  it('blocks a new name, normalized, and records it with the reason', async () => {
    const { service, repo, audit } = setup();
    await service.add('admin', { name: 'My_Evil.Lib', action: 'BLOCK', reason: 'stole tokens' });
    expect(repo.create).toHaveBeenCalledWith({ name: 'my-evil-lib', action: 'BLOCK', reason: 'stole tokens', actorId: 'admin', actorEmail: 'admin@entri.me' });
    expect(audit.create).toHaveBeenCalledWith(expect.objectContaining({
      action: 'PACKAGE_BLOCKED', targetType: 'PACKAGE', targetLabel: 'my-evil-lib', actorEmail: 'admin@entri.me', meta: { reason: 'stole tokens' },
    }));
  });

  it('refuses to block a name that is already blocked', async () => {
    await expect(setup().service.add('admin', { name: 'Coin_Hive', action: 'BLOCK', reason: null })).rejects.toThrow('already blocked by the built-in list');
    await expect(setup([rule('evil', 'BLOCK')]).service.add('admin', { name: 'evil', action: 'BLOCK', reason: null })).rejects.toThrow('already blocked');
    await expect(setup([], { BLOCKED_PACKAGES: 'evil' }).service.add('admin', { name: 'evil', action: 'BLOCK', reason: null })).rejects.toThrow('already blocked on the server');
  });

  it('blocks a name built in for one ecosystem only, so the other refuses it too', async () => {
    const { service, repo } = setup();
    await service.add('admin', { name: 'faker', action: 'BLOCK', reason: null });
    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'faker', action: 'BLOCK' }));
  });

  it('sends a block of an allowed built-in name to Undo, and refuses one the server allows', async () => {
    await expect(setup([rule('colors', 'ALLOW')]).service.add('admin', { name: 'colors', action: 'BLOCK', reason: null })).rejects.toThrow('Undo the allow');
    await expect(setup([], { ALLOWED_PACKAGES: 'evil' }).service.add('admin', { name: 'evil', action: 'BLOCK', reason: null })).rejects.toThrow('ALLOWED_PACKAGES');
  });

  it('allows a built-in name and records it', async () => {
    const { service, repo, audit } = setup();
    await service.add('admin', { name: 'Colors', action: 'ALLOW', reason: null });
    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'colors', action: 'ALLOW', reason: null }));
    expect(audit.create).toHaveBeenCalledWith(expect.objectContaining({ action: 'PACKAGE_ALLOWED', targetLabel: 'colors', meta: undefined }));
  });

  it('refuses to allow a name that is not built in, pointing an admin block at Remove', async () => {
    await expect(setup().service.add('admin', { name: 'left-pad', action: 'ALLOW', reason: null })).rejects.toThrow('Only built-in names');
    await expect(setup([rule('evil', 'BLOCK')]).service.add('admin', { name: 'evil', action: 'ALLOW', reason: null })).rejects.toThrow('Remove it instead');
  });

  it('refuses an allow that would change nothing because of the server', async () => {
    await expect(setup([rule('colors', 'ALLOW')]).service.add('admin', { name: 'colors', action: 'ALLOW', reason: null })).rejects.toThrow('already allowed');
    await expect(setup([], { ALLOWED_PACKAGES: 'colors' }).service.add('admin', { name: 'colors', action: 'ALLOW', reason: null })).rejects.toThrow('server already allows');
    await expect(setup([], { BLOCKED_PACKAGES: 'colors' }).service.add('admin', { name: 'colors', action: 'ALLOW', reason: null })).rejects.toThrow('BLOCKED_PACKAGES');
  });

  it('names an allow left over from a release that dropped the name from the built-in list', async () => {
    const stale = setup([rule('old-built-in', 'ALLOW')]);
    const message = 'An old allow entry for old-built-in is left from when it was built in; remove it first.';
    await expect(stale.service.add('admin', { name: 'old-built-in', action: 'BLOCK', reason: null })).rejects.toThrow(message);
    await expect(stale.service.add('admin', { name: 'Old_Built_In', action: 'ALLOW', reason: null })).rejects.toThrow(message);
    expect(stale.repo.create).not.toHaveBeenCalled();
    await stale.service.remove('admin', 'old-built-in');
    expect(stale.audit.create).toHaveBeenCalledWith(expect.objectContaining({ action: 'PACKAGE_ALLOW_REMOVED', targetLabel: 'old-built-in' }));
  });

  it('reports a duplicate from a concurrent add as a conflict', async () => {
    const { service, repo } = setup();
    repo.create.mockRejectedValueOnce(Object.assign(new Error('Unique constraint'), { code: 'P2002' }));
    await expect(service.add('admin', { name: 'evil', action: 'BLOCK', reason: null })).rejects.toMatchObject({ statusCode: 409 });
  });

  it('removes an entry by its normalized name and records which kind it was', async () => {
    const { service, repo, audit } = setup([rule('evil-lib', 'BLOCK', 'bad'), rule('colors', 'ALLOW')]);
    await service.remove('admin', 'Evil_Lib');
    await service.remove('admin', 'colors');
    expect(repo.deleteByName).toHaveBeenCalledWith('evil-lib');
    expect(audit.create).toHaveBeenNthCalledWith(1, expect.objectContaining({ action: 'PACKAGE_UNBLOCKED', targetLabel: 'evil-lib', meta: { reason: 'bad' } }));
    expect(audit.create).toHaveBeenNthCalledWith(2, expect.objectContaining({ action: 'PACKAGE_ALLOW_REMOVED', targetLabel: 'colors' }));
  });

  it('answers not found for a name with no entry', async () => {
    await expect(setup().service.remove('admin', 'event-stream')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('lists the built-in groups, entries, env lists and the effective list', async () => {
    const lists = await setup([rule('colors', 'ALLOW')], { BLOCKED_PACKAGES: 'a, B_c', ALLOWED_PACKAGES: 'faker' }).service.list();
    expect(lists.builtIn).toBe(BUILT_IN_PACKAGE_GROUPS);
    expect(lists.env).toEqual({ blocked: ['a', 'b-c'], allowed: ['faker'] });
    expect(lists.blocked).toEqual(expect.arrayContaining(['event-stream', 'a', 'b-c']));
    expect(lists.blocked).not.toEqual(expect.arrayContaining(['colors']));
    expect(lists.blocked).not.toEqual(expect.arrayContaining(['faker']));
  });
});
