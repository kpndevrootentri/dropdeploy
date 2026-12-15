import type { DatabaseCollection, DatabaseFieldType, DatabasePreset } from '@/types/database.types';

/** Mirrors the server checks, so a bad name is caught before the request. */
export const HANDLE_PATTERN = /^[a-z0-9]{3,20}$/;
export const COLLECTION_NAME_PATTERN = /^[a-z][a-z0-9_]{0,29}$/;

export const PRESETS: Array<{ value: DatabasePreset; label: string; help: string; example: string }> = [
  {
    value: 'public-cms',
    label: 'Public, edited only by you',
    help: 'Anyone can read. Your app cannot change it; adding records from this dashboard is coming soon.',
    example: 'A blog, a menu, an FAQ',
  },
  {
    value: 'public-read',
    label: 'Anyone reads, signed-in users write',
    help: "Anyone can read. Any signed-in user of your app can add, edit or delete.",
    example: 'A guestbook, a shared board',
  },
  {
    value: 'app-users',
    label: 'Only signed-in users',
    help: 'Signed-in users of your app can read and write every record.',
    example: 'A team task list',
  },
  {
    value: 'owner',
    label: 'Private to each user',
    help: 'Each signed-in user sees and changes only their own records. Adds an "owner" field.',
    example: 'Personal notes, a todo list',
  },
];

export function presetLabel(preset: string): string {
  return PRESETS.find((p) => p.value === preset)?.label ?? 'Custom rules';
}

/** Field types in plain words, advanced ones last. */
export const FIELD_TYPES: Array<{ value: DatabaseFieldType; label: string }> = [
  { value: 'text', label: 'Text' },
  { value: 'number', label: 'Number' },
  { value: 'bool', label: 'Yes / No' },
  { value: 'date', label: 'Date' },
  { value: 'email', label: 'Email' },
  { value: 'select', label: 'Pick from a list' },
  { value: 'relation', label: 'Link to another collection' },
  { value: 'json', label: 'Advanced: JSON' },
];

export function fieldTypeLabel(type: string): string {
  return FIELD_TYPES.find((t) => t.value === type)?.label ?? type;
}

export interface TemplateField {
  name: string;
  type: DatabaseFieldType;
  required: boolean;
  values?: string;
}

export interface CollectionTemplate {
  id: string;
  label: string;
  description: string;
  name: string;
  preset: DatabasePreset;
  fields: TemplateField[];
}

/** Starting points for the new-collection dialog; every one passes the server's checks (see the test). */
export const TEMPLATES: CollectionTemplate[] = [
  {
    id: 'notes', label: 'Notes', description: 'Private notes for each user', name: 'notes', preset: 'owner',
    fields: [{ name: 'title', type: 'text', required: true }, { name: 'body', type: 'text', required: false }],
  },
  {
    id: 'todos', label: 'Todo list', description: 'Each user ticks off their own tasks', name: 'todos', preset: 'owner',
    fields: [{ name: 'task', type: 'text', required: true }, { name: 'done', type: 'bool', required: false }, { name: 'due', type: 'date', required: false }],
  },
  {
    id: 'posts', label: 'Blog posts', description: 'Anyone reads, signed-in users write', name: 'posts', preset: 'public-read',
    fields: [
      { name: 'title', type: 'text', required: true },
      { name: 'content', type: 'text', required: false },
      { name: 'category', type: 'select', required: false, values: 'news, tutorial, other' },
    ],
  },
  {
    id: 'messages', label: 'Contact form', description: 'Visitors send you messages; each sees only their own', name: 'messages', preset: 'owner',
    fields: [{ name: 'email', type: 'email', required: true }, { name: 'message', type: 'text', required: true }],
  },
  { id: 'blank', label: 'Blank', description: 'Start from scratch', name: '', preset: 'public-read', fields: [{ name: '', type: 'text', required: false }] },
];

/** A handle to suggest from an email: the letters and digits before the @, cut to 20; '' when too short. */
export function suggestHandle(email: string | null | undefined): string {
  const base = (email ?? '').split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20);
  return HANDLE_PATTERN.test(base) ? base : '';
}

export interface CodeStep {
  title: string;
  code: string;
}

/** The connect guide, using the user's real names; a `<handle>_notes` placeholder when they have no collection yet. */
export function connectSteps(url: string, handle: string, collection: DatabaseCollection | null): CodeStep[] {
  return [
    { title: 'Install the PocketBase library in your app', code: 'npm install pocketbase' },
    { title: 'Connect to your database', code: `import PocketBase from 'pocketbase';\n\nconst pb = new PocketBase('${url}');` },
    {
      title: 'Let people sign up and log in',
      code: `await pb.collection('${handle}_users').create({ email, password, passwordConfirm: password });\nawait pb.collection('${handle}_users').authWithPassword(email, password);`,
    },
    {
      title: 'Save and read records',
      code: collection ? recordSnippet(collection.fullName, collection.fields, collection.preset) : recordSnippet(`${handle}_notes`, null),
    },
  ];
}

/** Code that saves one record and lists the newest ones; fills the fields with sample values. */
export function recordSnippet(
  fullName: string,
  fields: Array<{ name: string; type: string; values?: string[] }> | null,
  preset?: string,
): string {
  const sample: Record<string, string> = { text: "'Hello'", number: '1', bool: 'true', date: 'new Date().toISOString()', email: "'me@example.com'", json: '{}' };
  // Links need a real record id, so they are left out of the sample.
  const parts = (fields ?? [{ name: 'title', type: 'text' }]).flatMap((f) => {
    // JSON.stringify escapes quotes and backslashes, so any choice is a valid JS string.
    if (f.type === 'select') return f.values?.[0] ? [`${f.name}: ${JSON.stringify(f.values[0])}`] : [];
    return sample[f.type] ? [`${f.name}: ${sample[f.type]}`] : [];
  });
  // The owner preset only accepts records owned by the signed-in user.
  if (preset === 'owner') parts.push('owner: pb.authStore.record.id');
  return `await pb.collection('${fullName}').create(${parts.length ? `{ ${parts.join(', ')} }` : '{}'});\nconst { items } = await pb.collection('${fullName}').getList(1, 20, { sort: '-created' });`;
}

/** Same look as the other native selects (see api-tokens-card). */
export const SELECT_CLASS =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 text-base md:text-sm ring-offset-background focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50';
