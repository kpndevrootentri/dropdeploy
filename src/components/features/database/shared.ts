import type { DatabaseFieldType, DatabasePreset } from '@/types/database.types';

/** Mirrors the server checks, so a bad name is caught before the request. */
export const HANDLE_PATTERN = /^[a-z0-9]{3,20}$/;
export const COLLECTION_NAME_PATTERN = /^[a-z][a-z0-9_]{0,29}$/;

export const PRESETS: Array<{ value: DatabasePreset; label: string; help: string }> = [
  { value: 'public-cms', label: 'Public, edited only here', help: 'Anyone can read; records change only from Entrify, e.g. blog posts.' },
  { value: 'public-read', label: "Anyone reads, your app's signed-in users write", help: 'Anyone can read; any signed-in user of your app can add, edit or delete.' },
  { value: 'app-users', label: "Only your app's signed-in users", help: 'Signed-in users of your app can read and write every record.' },
  { value: 'owner', label: 'Each user sees only their own records', help: 'Adds an "owner" field; each signed-in user reads and writes only their own records.' },
];

export function presetLabel(preset: string): string {
  return PRESETS.find((p) => p.value === preset)?.label ?? 'Custom rules';
}

export const FIELD_TYPES: DatabaseFieldType[] = ['text', 'number', 'bool', 'date', 'email', 'select', 'json', 'relation'];

/** Same look as the other native selects (see api-tokens-card). */
export const SELECT_CLASS =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 text-base md:text-sm ring-offset-background focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50';
