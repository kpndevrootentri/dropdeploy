import { z } from 'zod';
import { ValidationError } from '@/lib/errors';

/** Page-number paging for list endpoints. Pair with usePaginatedList and <Pagination> on the client. */

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;
export const MAX_QUERY_LENGTH = 100;
// Keeps skip (page * pageSize) a small integer, so a huge ?page= answers 400 instead of failing in the database.
const MAX_PAGE = 1_000_000;

export interface PageQuery {
  page: number;
  pageSize: number;
  skip: number;
  take: number;
  /** Trimmed search text, '' when absent. */
  q: string;
}

export interface Page<T, M = undefined> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  /** List-specific extras, e.g. a filter count. */
  meta?: M;
}

/** True when the caller asked for a page, so a full-list endpoint can add paging without breaking older callers. */
export function wantsPage(params: URLSearchParams): boolean {
  return params.has('page') || params.has('pageSize') || params.has('q');
}

/** Reads ?page=&pageSize=&q=. Bad input throws ValidationError, which handleApiError answers with 400. */
export function parsePageQuery(
  params: URLSearchParams,
  opts: { defaultPageSize?: number; maxPageSize?: number } = {},
): PageQuery {
  const max = opts.maxPageSize ?? MAX_PAGE_SIZE;
  const pageMsg = 'page must be a whole number of 1 or more';
  const sizeMsg = `pageSize must be a whole number from 1 to ${max}`;
  const parsed = z
    .object({
      page: z.coerce.number(pageMsg).int(pageMsg).min(1, pageMsg).max(MAX_PAGE, pageMsg).default(1),
      pageSize: z.coerce
        .number(sizeMsg)
        .int(sizeMsg)
        .min(1, sizeMsg)
        .max(max, sizeMsg)
        .default(opts.defaultPageSize ?? DEFAULT_PAGE_SIZE),
      q: z
        .string()
        .trim()
        .max(MAX_QUERY_LENGTH, `Keep the search to ${MAX_QUERY_LENGTH} characters or fewer`)
        .default(''),
    })
    .safeParse({
      // An empty ?page= counts as absent.
      page: params.get('page') || undefined,
      pageSize: params.get('pageSize') || undefined,
      q: params.get('q') ?? undefined,
    });
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? 'Invalid page query');
  const { page, pageSize, q } = parsed.data;
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize, q };
}

/**
 * Wraps one page of rows and the full row count into the Page the client reads.
 *
 * @example
 * toPage(['a', 'b'], 27, { page: 2, pageSize: 25 })
 * // -> { items: ['a', 'b'], total: 27, page: 2, pageSize: 25, pageCount: 2 }
 * // List extras: { ...toPage(items, total, query), meta: { failedCount } }
 */
export function toPage<T>(items: T[], total: number, query: Pick<PageQuery, 'page' | 'pageSize'>): Page<T> {
  const { page, pageSize } = query;
  return { items, total, page, pageSize, pageCount: Math.max(1, Math.ceil(total / pageSize)) };
}
