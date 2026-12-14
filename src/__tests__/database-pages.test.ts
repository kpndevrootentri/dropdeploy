import { cellText } from '@/components/features/database/records-table';
import {
  COLLECTION_NAME_PATTERN,
  HANDLE_PATTERN,
  TEMPLATES,
  connectSteps,
  recordSnippet,
  suggestHandle,
} from '@/components/features/database/shared';
import { createCollectionSchema } from '@/validators/database.validator';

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

  it('offers only templates the server accepts', () => {
    for (const t of TEMPLATES.filter((x) => x.id !== 'blank')) {
      const fields = t.fields.map((f) => ({
        name: f.name, type: f.type, required: f.required,
        ...(f.values ? { values: f.values.split(',').map((v) => v.trim()) } : {}),
      }));
      expect(createCollectionSchema.safeParse({ name: t.name, preset: t.preset, fields }).success).toBe(true);
    }
  });

  it('never offers a template that shows one end user another user\'s records by default', () => {
    expect(TEMPLATES.find((t) => t.id === 'messages')?.preset).toBe('owner');
  });

  it('suggests a handle from the email only when it is valid', () => {
    expect(suggestHandle('Vishnu.V@entri.me')).toBe('vishnuv');
    expect(suggestHandle('a.b@x.co')).toBe('');
    expect(suggestHandle('x'.repeat(30) + '@x.co')).toHaveLength(20);
    expect(suggestHandle(null)).toBe('');
  });

  it('writes code that sets the owner for private collections', () => {
    expect(recordSnippet('vis_notes', [{ name: 'title', type: 'text' }], 'owner')).toContain("title: 'Hello', owner: pb.authStore.record.id");
    expect(recordSnippet('vis_posts', [{ name: 'status', type: 'select', values: ['draft', 'published'] }], 'public-read')).toContain('create({ status: "draft" })');
    expect(recordSnippet('x_y', [{ name: 's', type: 'select', values: [`it's "q"`] }])).toContain('s: "it\'s \\"q\\""');
    expect(recordSnippet('vis_links', [{ name: 'post', type: 'relation' }])).toContain('create({})');
    const steps = connectSteps('https://db.test', 'vis', null);
    expect(steps.map((st) => st.code).join('\n')).toContain("vis_users");
    expect(steps[3].code).toContain('vis_notes');
  });
});
