import { ConflictError, NotFoundError, QuotaExceededError, ValidationError } from '@/lib/errors';
import { toPage, type Page, type PageQuery } from '@/lib/pagination';
import { withRedisLock } from '@/lib/redis-lock';
import { userRepository, type IUserRepository } from '@/repositories/user.repository';
import { DB_HANDLE_REGEX, DB_NAME_REGEX, type CreateCollectionDto } from '@/validators/database.validator';
import {
  canUseDatabase,
  DatabaseNotConfiguredError,
  pocketBaseClient,
  pocketBaseSettings,
  type IPocketBaseClient,
  type PocketBaseSettings,
} from './pocketbase-client';
import {
  buildCollectionPayload,
  buildUsersCollectionPayload,
  ownsCollection,
  toCollectionView,
  usersCollectionName,
  type CollectionView,
  type PbCollection,
} from './payload';

export const COLLECTION_LIMIT = 10;
const COLLECTION_LOCK_TTL_MS = 30_000;
// PocketBase's default record id: 15 lowercase letters and digits.
const RECORD_ID_REGEX = /^[a-z0-9]{15}$/;

export interface DatabaseStatus {
  available: boolean;
  enabled: boolean;
  handle: string | null;
  url: string | null;
  collectionLimit: number;
}

export interface AppUser {
  id: string;
  email: string;
  verified: boolean;
  created: string;
}

interface PbList<T> {
  items: T[];
  totalItems: number;
}

/**
 * Each user's space in the shared PocketBase. Every method resolves the user's
 * handle from our database and works only on collections named "<handle>_…";
 * no client-supplied full name is ever trusted.
 */
export class DatabaseService {
  constructor(
    private readonly users: Pick<IUserRepository, 'findById' | 'claimDbHandle' | 'releaseDbHandle'>,
    private readonly client: IPocketBaseClient,
    private readonly getSettings: () => PocketBaseSettings | null = pocketBaseSettings,
  ) {}

  async getStatus(userId: string): Promise<DatabaseStatus> {
    const settings = this.getSettings();
    const user = await this.users.findById(userId);
    return {
      available: canUseDatabase(settings, user?.email),
      enabled: Boolean(user?.dbHandle),
      handle: user?.dbHandle ?? null,
      url: settings?.publicUrl ?? null,
      collectionLimit: COLLECTION_LIMIT,
    };
  }

  async enable(userId: string, handle: string): Promise<DatabaseStatus> {
    if (!canUseDatabase(this.getSettings(), (await this.users.findById(userId))?.email)) throw new DatabaseNotConfiguredError();
    if (!DB_HANDLE_REGEX.test(handle)) throw new ValidationError('Use 3 to 20 lowercase letters and digits for your handle');
    // The unique column claims the handle before anything exists in PocketBase.
    if (!(await this.users.claimDbHandle(userId, handle))) throw new ConflictError('Your database is already turned on');
    try {
      await this.client.request('POST', '/api/collections', buildUsersCollectionPayload(handle));
    } catch (err) {
      // A lost response can hide a create that succeeded: keep the handle then, or the collection is orphaned.
      const exists = await this.client.request('GET', `/api/collections/${usersCollectionName(handle)}`).then(() => true, () => false);
      if (!exists) {
        await this.users.releaseDbHandle(userId);
        throw err;
      }
    }
    return this.getStatus(userId);
  }

  async listCollections(userId: string): Promise<CollectionView[]> {
    const handle = await this.requireHandle(userId);
    const own = await this.ownCollections(handle);
    return own.filter((c) => c.name !== usersCollectionName(handle)).map((c) => toCollectionView(handle, c, own));
  }

  async createCollection(userId: string, dto: CreateCollectionDto): Promise<CollectionView> {
    const handle = await this.requireHandle(userId);
    // Collections live in PocketBase, not our database, so a per-user lock around the count and create keeps the limit exact.
    // The TTL outlasts both PocketBase calls (10 s abort each); a Redis lock holds no database connection meanwhile.
    return withRedisLock(`db-collection:lock:${userId}`, COLLECTION_LOCK_TTL_MS, async () => {
      const own = await this.ownCollections(handle);
      if (own.filter((c) => c.name !== usersCollectionName(handle)).length >= COLLECTION_LIMIT) {
        throw new QuotaExceededError(`You can have at most ${COLLECTION_LIMIT} collections. Delete one first.`);
      }
      const created = await this.client.request<PbCollection>('POST', '/api/collections', buildCollectionPayload(handle, dto, own));
      return toCollectionView(handle, created, own);
    });
  }

  async deleteCollection(userId: string, name: string): Promise<void> {
    const collection = await this.ownCollection(userId, name);
    await this.client.request('DELETE', `/api/collections/${collection.name}`);
  }

  async listRecords(userId: string, name: string, query: Pick<PageQuery, 'page' | 'pageSize'>): Promise<Page<Record<string, unknown>>> {
    const collection = await this.ownCollection(userId, name);
    return this.listPage<Record<string, unknown>>(collection.name, query);
  }

  async deleteRecord(userId: string, name: string, id: string): Promise<void> {
    const collection = await this.ownCollection(userId, name);
    await this.client.request('DELETE', `/api/collections/${collection.name}/records/${recordId(id)}`);
  }

  async listAppUsers(userId: string, query: Pick<PageQuery, 'page' | 'pageSize'>): Promise<Page<AppUser>> {
    const handle = await this.requireHandle(userId);
    const page = await this.listPage<AppUser>(usersCollectionName(handle), query);
    return { ...page, items: page.items.map(({ id, email, verified, created }) => ({ id, email, verified, created })) };
  }

  async deleteAppUser(userId: string, id: string): Promise<void> {
    const handle = await this.requireHandle(userId);
    await this.client.request('DELETE', `/api/collections/${usersCollectionName(handle)}/records/${recordId(id)}`);
  }

  /** Removes every collection of the user's. A no-op when the feature is off or the user never turned it on. */
  async deleteAllForUser(userId: string): Promise<void> {
    if (!this.getSettings()) return;
    const handle = (await this.users.findById(userId))?.dbHandle;
    if (!handle) return;
    let remaining = await this.ownCollections(handle);
    // PocketBase refuses to delete a collection another one links to, so delete the unreferenced ones first.
    // Links only ever point at collections that existed before, so there is no cycle.
    while (remaining.length > 0) {
      const referenced = new Set(remaining.flatMap((c) => c.fields.filter((f) => f.type === 'relation').map((f) => f.collectionId)));
      const free = remaining.filter((c) => !referenced.has(c.id));
      if (free.length === 0) throw new ConflictError('Could not work out an order to delete the database collections in');
      for (const c of free) await this.client.request('DELETE', `/api/collections/${c.name}`);
      remaining = remaining.filter((c) => !free.includes(c));
    }
  }

  private async requireHandle(userId: string): Promise<string> {
    const user = await this.users.findById(userId);
    if (!canUseDatabase(this.getSettings(), user?.email)) throw new DatabaseNotConfiguredError();
    const handle = user?.dbHandle;
    if (!handle) throw new ConflictError('Turn on your database first');
    return handle;
  }

  /** One of the user's own collections by short name; never their auth collection (it has its own endpoints). */
  private async ownCollection(userId: string, name: string): Promise<PbCollection> {
    if (!DB_NAME_REGEX.test(name) || name === 'users') throw new NotFoundError('Collection');
    const handle = await this.requireHandle(userId);
    const found = (await this.ownCollections(handle)).find((c) => c.name === `${handle}_${name}`);
    if (!found) throw new NotFoundError('Collection');
    return found;
  }

  private async ownCollections(handle: string): Promise<PbCollection[]> {
    if (!DB_HANDLE_REGEX.test(handle)) throw new ValidationError('Invalid database handle');
    // In a LIKE "_" matches any character, so the filter over-fetches; the exact prefix check below decides.
    const filter = encodeURIComponent(`(name~'${handle}_%')`);
    const all: PbCollection[] = [];
    for (let page = 1; ; page++) {
      const res = await this.client.request<PbList<PbCollection>>('GET', `/api/collections?filter=${filter}&perPage=200&page=${page}`);
      all.push(...res.items);
      if (res.items.length === 0 || all.length >= res.totalItems) break;
    }
    return all.filter((c) => ownsCollection(handle, c.name));
  }

  private async listPage<T>(fullName: string, query: Pick<PageQuery, 'page' | 'pageSize'>): Promise<Page<T>> {
    const res = await this.client.request<PbList<T>>(
      'GET',
      `/api/collections/${fullName}/records?page=${query.page}&perPage=${query.pageSize}&sort=-created`,
    );
    return toPage(res.items, res.totalItems, query);
  }
}

function recordId(id: string): string {
  if (!RECORD_ID_REGEX.test(id)) throw new NotFoundError('Record');
  return id;
}

export const databaseService = new DatabaseService(userRepository, pocketBaseClient);
