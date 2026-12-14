import {
  buildCollectionPayload,
  buildUsersCollectionPayload,
  ownsCollection,
  presetFromRules,
  presetRules,
  toCollectionView,
  type PbCollection,
} from '@/services/database/payload';
import { createCollectionSchema, enableDatabaseSchema } from '@/validators/database.validator';
import { ForbiddenError } from '@/lib/errors';
import type { z } from 'zod';

const G = '@request.auth.collectionName = "vis_users"';
const own = [{ id: 'usr', name: 'vis_users' }, { id: 'pst', name: 'vis_posts' }];
const dto = (over: Partial<z.input<typeof createCollectionSchema>> = {}) =>
  createCollectionSchema.parse({ name: 'notes', preset: 'app-users', fields: [], ...over });

describe('presetRules', () => {
  it('builds the exact rules for each preset', () => {
    expect(presetRules('vis', 'public-cms')).toEqual({ listRule: '', viewRule: '', createRule: null, updateRule: null, deleteRule: null });
    expect(presetRules('vis', 'public-read')).toEqual({ listRule: '', viewRule: '', createRule: G, updateRule: G, deleteRule: G });
    expect(presetRules('vis', 'app-users')).toEqual({ listRule: G, viewRule: G, createRule: G, updateRule: G, deleteRule: G });
    const mine = `${G} && owner = @request.auth.id`;
    expect(presetRules('vis', 'owner')).toEqual({
      listRule: mine,
      viewRule: mine,
      createRule: `${G} && @request.body.owner = @request.auth.id`,
      updateRule: `${mine} && (@request.body.owner:isset = false || @request.body.owner = @request.auth.id)`,
      deleteRule: mine,
    });
  });

  it('refuses a handle that could break out of the rule', () => {
    expect(() => presetRules('vis" || 1=1', 'app-users')).toThrow('Invalid database handle');
  });

  it('round-trips through presetFromRules, and anything else is custom', () => {
    for (const p of ['public-cms', 'public-read', 'app-users', 'owner'] as const) {
      expect(presetFromRules('vis', presetRules('vis', p))).toBe(p);
    }
    expect(presetFromRules('vis', { ...presetRules('vis', 'app-users'), listRule: '' })).toBe('custom');
    // Another tenant's rules never count as this one's preset.
    expect(presetFromRules('vis', presetRules('visx', 'app-users'))).toBe('custom');
  });
});

describe('ownsCollection', () => {
  it.each([
    ['vis_notes', true],
    ['vis_users', true],
    ['vishnu_notes', false],
    ['vis2_x', false],
    ['vis', false],
    ['xvis_notes', false],
  ])('vis owns %s: %s', (name, owned) => {
    expect(ownsCollection('vis', name)).toBe(owned);
  });
});

describe('buildUsersCollectionPayload', () => {
  it('allows public sign-up and lets each app user see only themself', () => {
    const self = 'id = @request.auth.id';
    expect(buildUsersCollectionPayload('vis')).toMatchObject({
      name: 'vis_users',
      type: 'auth',
      createRule: '',
      listRule: self,
      viewRule: self,
      updateRule: self,
      deleteRule: self,
    });
  });
});

describe('buildCollectionPayload', () => {
  it('prefixes the name, applies the preset and caps text and json', () => {
    const payload = buildCollectionPayload('vis', dto({
      fields: [
        { name: 'title', type: 'text', required: true },
        { name: 'meta', type: 'json' },
        { name: 'kind', type: 'select', values: ['a', 'b'] },
        { name: 'post', type: 'relation', target: 'posts' },
        { name: 'n', type: 'number' },
      ],
    }), own);
    expect(payload).toMatchObject({ name: 'vis_notes', type: 'base', ...presetRules('vis', 'app-users') });
    expect(payload.fields).toEqual(expect.arrayContaining([
      { name: 'title', type: 'text', required: true, max: 10000 },
      { name: 'meta', type: 'json', required: false, maxSize: 65536 },
      { name: 'kind', type: 'select', required: false, values: ['a', 'b'], maxSelect: 1 },
      { name: 'post', type: 'relation', required: false, collectionId: 'pst', maxSelect: 1 },
      { name: 'n', type: 'number', required: false },
      expect.objectContaining({ name: 'created', type: 'autodate' }),
    ]));
  });

  it('adds a required owner relation to the app users for the owner preset', () => {
    const payload = buildCollectionPayload('vis', dto({ preset: 'owner' }), own);
    expect(payload.fields).toContainEqual(expect.objectContaining({
      name: 'owner', type: 'relation', required: true, collectionId: 'usr', maxSelect: 1,
    }));
    expect(payload.createRule).toBe(`${G} && @request.body.owner = @request.auth.id`);
  });

  it("refuses a relation to another tenant's collection, even if the caller passes it in", () => {
    const withOthers = [...own, { id: 'oth', name: 'vishnu_posts' }, { id: 'oth2', name: 'vis2_posts' }];
    for (const target of ['vishnu_posts', 'nope']) {
      expect(() => buildCollectionPayload('vis', dto({ fields: [{ name: 'p', type: 'relation', target }] }), withOthers))
        .toThrow(ForbiddenError);
    }
    // "vis2_posts" is never reachable from vis: the target is always prefixed with vis_.
    const unvalidated = { ...dto(), fields: [{ name: 'p', type: 'relation' as const, required: false, target: '2_posts' }] };
    expect(() => buildCollectionPayload('vis', unvalidated, withOthers))
      .toThrow(ForbiddenError);
  });

  it('refuses a name the user already has, and the reserved users name', () => {
    expect(() => buildCollectionPayload('vis', dto({ name: 'posts' }), own)).toThrow('already have');
    expect(() => buildCollectionPayload('vis', { ...dto(), name: 'users' }, own)).toThrow('Invalid collection name');
  });
});

describe('toCollectionView', () => {
  it('shows short names, the preset and relation targets, hiding system fields', () => {
    const c: PbCollection = {
      id: 'nts',
      name: 'vis_notes',
      type: 'base',
      ...presetRules('vis', 'owner'),
      fields: [
        { name: 'id', type: 'text', system: true },
        { name: 'title', type: 'text', required: true },
        { name: 'post', type: 'relation', collectionId: 'pst' },
        { name: 'owner', type: 'relation', collectionId: 'usr', required: true },
        { name: 'created', type: 'autodate' },
      ],
    };
    expect(toCollectionView('vis', c, own)).toEqual({
      name: 'notes',
      fullName: 'vis_notes',
      preset: 'owner',
      fields: [
        { name: 'title', type: 'text', required: true },
        { name: 'post', type: 'relation', required: false, target: 'posts' },
      ],
    });
  });
});

describe('database validators', () => {
  it.each(['vis', 'abc123', 'a'.repeat(20)])('accepts handle %s', (handle) => {
    expect(enableDatabaseSchema.safeParse({ handle }).success).toBe(true);
  });
  it.each(['ab', 'vis_x', 'a'.repeat(21), 'vis-x', 'vís'])('refuses handle %s', (handle) => {
    expect(enableDatabaseSchema.safeParse({ handle }).success).toBe(false);
  });

  it.each([
    [{ name: 'users' }],
    [{ name: 'Notes' }],
    [{ name: '1notes' }],
    [{ name: 'a'.repeat(31) }],
    [{ preset: 'custom' }],
    [{ fields: [{ name: 'id', type: 'text' }] }],
    [{ fields: [{ name: 'owner', type: 'text' }] }],
    [{ fields: [{ name: 'expand', type: 'text' }] }],
    [{ fields: [{ name: 'x', type: 'file' }] }],
    [{ fields: [{ name: 'x', type: 'select' }] }],
    [{ fields: [{ name: 'x', type: 'select', values: Array.from({ length: 51 }, (_, i) => `v${i}`) }] }],
    [{ fields: [{ name: 'x', type: 'relation' }] }],
    [{ fields: [{ name: 'x', type: 'text' }, { name: 'x', type: 'number' }] }],
    [{ fields: Array.from({ length: 31 }, (_, i) => ({ name: `f${i}`, type: 'text' })) }],
  ])('refuses %j', (over) => {
    expect(createCollectionSchema.safeParse({ name: 'notes', preset: 'app-users', fields: [], ...over }).success).toBe(false);
  });

  it('drops options that do not belong to the field type', () => {
    const parsed = createCollectionSchema.parse({
      name: 'notes', preset: 'owner', fields: [{ name: 'x', type: 'text', values: ['a'], target: 'posts' }],
    });
    expect(parsed.fields).toEqual([{ name: 'x', type: 'text', required: false }]);
  });
});
