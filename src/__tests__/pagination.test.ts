import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, MAX_QUERY_LENGTH, parsePageQuery, toPage, wantsPage } from '@/lib/pagination';
import { ValidationError } from '@/lib/errors';
import { handleApiError } from '@/lib/api-error';

const qs = (s: string): URLSearchParams => new URLSearchParams(s);

describe('wantsPage', () => {
  it('is true only when the request asks for a page or a search', () => {
    expect(wantsPage(qs(''))).toBe(false);
    expect(wantsPage(qs('status=failed'))).toBe(false);
    expect(wantsPage(qs('page=2'))).toBe(true);
    expect(wantsPage(qs('pageSize=10'))).toBe(true);
    expect(wantsPage(qs('q='))).toBe(true);
  });
});

describe('parsePageQuery', () => {
  it('defaults to the first page of 25 with no search', () => {
    expect(DEFAULT_PAGE_SIZE).toBe(25);
    expect(parsePageQuery(qs(''))).toEqual({ page: 1, pageSize: 25, skip: 0, take: 25, q: '' });
    // An empty value counts as absent.
    expect(parsePageQuery(qs('page=&pageSize=&q='))).toEqual({ page: 1, pageSize: 25, skip: 0, take: 25, q: '' });
  });

  it('turns page and pageSize into skip and take, and trims the search', () => {
    expect(parsePageQuery(qs('page=3&pageSize=10&q=%20%20alice%20'))).toEqual({
      page: 3, pageSize: 10, skip: 20, take: 10, q: 'alice',
    });
  });

  it('accepts the bounds and takes per-list defaults', () => {
    expect(parsePageQuery(qs(`pageSize=${MAX_PAGE_SIZE}`)).pageSize).toBe(100);
    expect(parsePageQuery(qs('pageSize=1')).pageSize).toBe(1);
    expect(parsePageQuery(qs('q=' + 'a'.repeat(MAX_QUERY_LENGTH))).q).toHaveLength(MAX_QUERY_LENGTH);
    expect(parsePageQuery(qs(''), { defaultPageSize: 50 }).pageSize).toBe(50);
    expect(parsePageQuery(qs('pageSize=200'), { maxPageSize: 200 }).pageSize).toBe(200);
  });

  it.each([
    'page=0', 'page=-1', 'page=abc', 'page=1.5', 'page=99999999999',
    'pageSize=0', `pageSize=${MAX_PAGE_SIZE + 1}`, 'pageSize=ten',
    'q=' + 'a'.repeat(MAX_QUERY_LENGTH + 1),
  ])('rejects %s with a 400', (s) => {
    let caught: unknown;
    try {
      parsePageQuery(qs(s));
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ValidationError);
    expect(handleApiError(caught).status).toBe(400);
  });

  it('caps pageSize at the list maximum', () => {
    expect(() => parsePageQuery(qs('pageSize=60'), { maxPageSize: 50 })).toThrow('pageSize must be a whole number from 1 to 50');
  });
});

describe('toPage', () => {
  const query = { page: 2, pageSize: 25 };

  it('counts pages, with at least one for an empty list', () => {
    expect(toPage([], 0, query).pageCount).toBe(1);
    expect(toPage([], 25, query).pageCount).toBe(1);
    expect(toPage([], 26, query).pageCount).toBe(2);
    expect(toPage([], 312, query).pageCount).toBe(13);
  });

  it('echoes the query, and list extras spread in as meta', () => {
    expect(toPage(['a'], 30, query)).toStrictEqual({ items: ['a'], total: 30, page: 2, pageSize: 25, pageCount: 2 });
    expect({ ...toPage(['a'], 30, query), meta: { failedCount: 4 } }).toStrictEqual({
      items: ['a'], total: 30, page: 2, pageSize: 25, pageCount: 2, meta: { failedCount: 4 },
    });
  });
});
