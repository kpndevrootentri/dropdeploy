import { ForbiddenError, ValidationError } from '@/lib/errors';
import {
  DB_HANDLE_REGEX,
  DB_NAME_REGEX,
  DB_PRESETS,
  type CreateCollectionDto,
  type DbPreset,
} from '@/validators/database.validator';

/**
 * Every access rule a tenant's collection gets is built here from a preset.
 * Tenants never write rules: a rule that mentions another tenant's collection
 * lets its author probe that collection's data.
 */

export const TEXT_MAX = 10_000;
export const JSON_MAX_SIZE = 65_536;

export interface PbField {
  id?: string;
  name: string;
  type: string;
  required?: boolean;
  system?: boolean;
  values?: string[];
  collectionId?: string;
  [option: string]: unknown;
}

export interface PbCollection {
  id: string;
  name: string;
  type: string;
  listRule: string | null;
  viewRule: string | null;
  createRule: string | null;
  updateRule: string | null;
  deleteRule: string | null;
  fields: PbField[];
}

export type Rules = Pick<PbCollection, 'listRule' | 'viewRule' | 'createRule' | 'updateRule' | 'deleteRule'>;

export interface CollectionView {
  name: string;
  fullName: string;
  preset: DbPreset | 'custom';
  fields: { name: string; type: string; required: boolean; values?: string[]; target?: string }[];
}

export const usersCollectionName = (handle: string): string => `${handle}_users`;

/** True when `fullName` belongs to `handle`. Handles have no "_", so no other handle shares the prefix. */
export function ownsCollection(handle: string, fullName: string): boolean {
  return fullName.startsWith(`${handle}_`);
}

function assertHandle(handle: string): void {
  // Handles are interpolated into rules and filters; anything else must never get there.
  if (!DB_HANDLE_REGEX.test(handle)) throw new ValidationError('Invalid database handle');
}

export function presetRules(handle: string, preset: DbPreset): Rules {
  assertHandle(handle);
  const g = `@request.auth.collectionName = "${usersCollectionName(handle)}"`;
  switch (preset) {
    case 'public-cms':
      return { listRule: '', viewRule: '', createRule: null, updateRule: null, deleteRule: null };
    case 'public-read':
      return { listRule: '', viewRule: '', createRule: g, updateRule: g, deleteRule: g };
    case 'app-users':
      return { listRule: g, viewRule: g, createRule: g, updateRule: g, deleteRule: g };
    case 'owner': {
      const mine = `${g} && owner = @request.auth.id`;
      return { listRule: mine, viewRule: mine, createRule: `${g} && @request.body.owner = @request.auth.id`,
        // Without the body check an owner could hand a record to another user and push it into their list.
        updateRule: `${mine} && (@request.body.owner:isset = false || @request.body.owner = @request.auth.id)`,
        deleteRule: mine };
    }
  }
}

// PocketBase only adds the id field to collections made through the API; records are listed newest first by `created`.
const AUTODATE_FIELDS: PbField[] = [
  { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
  { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
];

/** The auth collection the user's app signs its end users into. Anyone may sign up; each sees only themself. */
export function buildUsersCollectionPayload(handle: string): Omit<PbCollection, 'id'> {
  assertHandle(handle);
  const self = 'id = @request.auth.id';
  return {
    name: usersCollectionName(handle),
    type: 'auth',
    listRule: self,
    viewRule: self,
    createRule: '',
    updateRule: self,
    deleteRule: self,
    fields: AUTODATE_FIELDS,
  };
}

/**
 * The PocketBase create payload for one of `handle`'s collections. `own` is the
 * user's existing collections (already filtered by ownership); relations may
 * only point at those.
 */
export function buildCollectionPayload(
  handle: string,
  dto: CreateCollectionDto,
  own: Pick<PbCollection, 'id' | 'name'>[],
): Omit<PbCollection, 'id'> {
  assertHandle(handle);
  if (!DB_NAME_REGEX.test(dto.name) || dto.name === 'users') throw new ValidationError('Invalid collection name');
  if (!DB_PRESETS.includes(dto.preset)) throw new ValidationError('Pick one of the access presets');
  const fullName = `${handle}_${dto.name}`;
  // Re-checked here so a caller that passes unfiltered collections still cannot link outside the tenant.
  const mine = own.filter((c) => ownsCollection(handle, c.name));
  if (mine.some((c) => c.name === fullName)) throw new ValidationError(`You already have a collection named "${dto.name}"`);
  const idOf = (short: string): string => {
    const target = mine.find((c) => c.name === `${handle}_${short}`);
    if (!DB_NAME_REGEX.test(short) || !target) throw new ForbiddenError(`Links can only point to your own collections ("${short}" is not one)`);
    return target.id;
  };

  const fields: PbField[] = dto.fields.map((f) => {
    const base = { name: f.name, type: f.type, required: f.required ?? false };
    switch (f.type) {
      case 'text':
        return { ...base, max: TEXT_MAX };
      case 'json':
        return { ...base, maxSize: JSON_MAX_SIZE };
      case 'select':
        return { ...base, values: f.values ?? [], maxSelect: 1 };
      case 'relation':
        return { ...base, collectionId: idOf(f.target ?? ''), maxSelect: 1 };
      default:
        return base;
    }
  });
  if (dto.preset === 'owner') {
    // cascadeDelete: deleting one of the app's users takes their records with them instead of being refused.
    fields.push({ name: 'owner', type: 'relation', required: true, collectionId: idOf('users'), maxSelect: 1, cascadeDelete: true });
  }

  return { name: fullName, type: 'base', ...presetRules(handle, dto.preset), fields: [...fields, ...AUTODATE_FIELDS] };
}

export function presetFromRules(handle: string, rules: Rules): DbPreset | 'custom' {
  const keys = ['listRule', 'viewRule', 'createRule', 'updateRule', 'deleteRule'] as const;
  return DB_PRESETS.find((p) => {
    const expected = presetRules(handle, p);
    return keys.every((k) => expected[k] === rules[k]);
  }) ?? 'custom';
}

const HIDDEN_FIELDS = new Set(['id', 'created', 'updated', 'owner']);

/** A collection as the API returns it. `all` maps relation targets back to short names. */
export function toCollectionView(handle: string, c: PbCollection, all: Pick<PbCollection, 'id' | 'name'>[]): CollectionView {
  const prefix = `${handle}_`;
  return {
    name: c.name.slice(prefix.length),
    fullName: c.name,
    preset: presetFromRules(handle, c),
    fields: c.fields
      .filter((f) => !f.system && !HIDDEN_FIELDS.has(f.name))
      .map((f) => {
        const target = f.type === 'relation' ? all.find((o) => o.id === f.collectionId)?.name : undefined;
        return {
          name: f.name,
          type: f.type,
          required: Boolean(f.required),
          ...(f.type === 'select' ? { values: f.values ?? [] } : {}),
          ...(f.type === 'relation' ? { target: target?.startsWith(prefix) ? target.slice(prefix.length) : '' } : {}),
        };
      }),
  };
}
