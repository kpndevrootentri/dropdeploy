/** Shapes of the /api/database endpoints, one shared PocketBase server where each user owns "<handle>_*" collections. */

export type DatabasePreset = 'public-cms' | 'public-read' | 'app-users' | 'owner';

export type DatabaseFieldType = 'text' | 'number' | 'bool' | 'date' | 'email' | 'select' | 'json' | 'relation';

/** GET and POST /api/database. */
export interface DatabaseStatus {
  available: boolean;
  enabled: boolean;
  handle: string | null;
  url: string | null;
  collectionLimit: number;
}

export interface DatabaseField {
  name: string;
  type: string;
  required: boolean;
  values?: string[];
  /** Short name of the related collection. */
  target?: string;
}

/** An item of GET /api/database/collections; name is the short name, fullName carries the handle. */
export interface DatabaseCollection {
  name: string;
  fullName: string;
  preset: DatabasePreset | 'custom';
  fields: DatabaseField[];
}

/** POST /api/database/collections. */
export interface NewDatabaseCollection {
  name: string;
  preset: DatabasePreset;
  fields: Array<{ name: string; type: DatabaseFieldType; required?: boolean; values?: string[]; target?: string }>;
}

/** An item of GET /api/database/users: an end user of the student's app. */
export interface DatabaseAppUser {
  id: string;
  email: string;
  verified: boolean;
  created: string;
}
