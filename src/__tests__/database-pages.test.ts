import { cellText } from '@/components/features/database/records-table';
import { COLLECTION_NAME_PATTERN, HANDLE_PATTERN } from '@/components/features/database/shared';

describe('database pages', () => {
  it('renders record values as one line of text', () => {
    expect(cellText(null)).toBe('');
    expect(cellText(undefined)).toBe('');
    expect(cellText(false)).toBe('false');
    expect(cellText(3)).toBe('3');
    expect(cellText({ a: [1] })).toBe('{"a":[1]}');
    const long = cellText('x'.repeat(200));
    expect(long).toHaveLength(80);
    expect(long.endsWith('…')).toBe(true);
  });

  it('mirrors the server name rules', () => {
    expect(HANDLE_PATTERN.test('ana42')).toBe(true);
    expect(HANDLE_PATTERN.test('an')).toBe(false);
    expect(HANDLE_PATTERN.test('ana_42')).toBe(false);
    expect(HANDLE_PATTERN.test('Ana42')).toBe(false);
    expect(COLLECTION_NAME_PATTERN.test('blog_posts')).toBe(true);
    expect(COLLECTION_NAME_PATTERN.test('1posts')).toBe(false);
  });
});
