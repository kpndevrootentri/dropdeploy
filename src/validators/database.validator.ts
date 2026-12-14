import { z } from 'zod';

/**
 * No underscores: ownership is "collection name starts with <handle>_", so a
 * handle containing "_" could claim another user's prefix.
 */
export const DB_HANDLE_REGEX = /^[a-z0-9]{3,20}$/;
/** Short collection names and field names. */
export const DB_NAME_REGEX = /^[a-z][a-z0-9_]{0,29}$/;
export const DB_PRESETS = ['public-cms', 'public-read', 'app-users', 'owner'] as const;
export const DB_FIELD_TYPES = ['text', 'number', 'bool', 'date', 'email', 'select', 'json', 'relation'] as const;
// PocketBase system fields, the owner field the "owner" preset adds, and record keys PocketBase sets itself.
const RESERVED_FIELD_NAMES = new Set(['id', 'created', 'updated', 'owner', 'collectionid', 'collectionname', 'expand']);

export type DbPreset = (typeof DB_PRESETS)[number];
export type DbFieldType = (typeof DB_FIELD_TYPES)[number];

export const enableDatabaseSchema = z.object({
  handle: z
    .string()
    .trim()
    .toLowerCase()
    .regex(DB_HANDLE_REGEX, 'Use 3 to 20 lowercase letters and digits for your handle'),
});

const nameMessage = 'Names start with a lowercase letter and use only lowercase letters, digits and _ (30 at most)';

const fieldSchema = z
  .object({
    name: z
      .string()
      .regex(DB_NAME_REGEX, nameMessage)
      .refine(
        (n) => !RESERVED_FIELD_NAMES.has(n.toLowerCase()),
        'id, created, updated, owner, collectionId, collectionName and expand are reserved field names',
      ),
    type: z.enum(DB_FIELD_TYPES),
    required: z.boolean().default(false),
    values: z.array(z.string().trim().min(1).max(100)).min(1).max(50).optional(),
    target: z.string().regex(DB_NAME_REGEX, nameMessage).optional(),
  })
  .superRefine((f, ctx) => {
    if (f.type === 'select' && !f.values) ctx.addIssue({ code: 'custom', message: `Give "${f.name}" 1 to 50 options` });
    if (f.type === 'relation' && !f.target) ctx.addIssue({ code: 'custom', message: `Pick which collection "${f.name}" links to` });
  })
  // Keep only the options that belong to the type.
  .transform(({ values, target, ...f }) => ({
    ...f,
    ...(f.type === 'select' ? { values } : {}),
    ...(f.type === 'relation' ? { target } : {}),
  }));

export const createCollectionSchema = z.object({
  name: z
    .string()
    .regex(DB_NAME_REGEX, nameMessage)
    .refine((n) => n !== 'users', '"users" is taken by your app\'s sign-ins'),
  preset: z.enum(DB_PRESETS),
  fields: z
    .array(fieldSchema)
    .max(30, 'A collection can have at most 30 fields')
    .refine((fs) => new Set(fs.map((f) => f.name)).size === fs.length, 'Field names must be different'),
});

export type CreateCollectionDto = z.infer<typeof createCollectionSchema>;
export type CollectionFieldDto = CreateCollectionDto['fields'][number];
