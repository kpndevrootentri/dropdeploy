/**
 * @jest-environment jsdom
 */
import * as fs from 'fs';
import * as path from 'path';
import { fireEvent, render, screen } from '@testing-library/react';
import { DocsSearch, searchDocs } from '@/components/docs/docs-search';
import { NAV_SECTIONS } from '@/components/docs/docs-sidebar';

const push = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push }), usePathname: () => '/docs' }));

const type = (value: string): void => {
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search the docs' }), { target: { value } });
};

describe('searchDocs', () => {
  it.each([
    ['remove site', '/docs/delete-project'],
    ['How do I delete a project?', '/docs/delete-project'],
    ['  DELETE   Projects ', '/docs/delete-project'],
    ['get rid of my website', '/docs/delete-project'],
    ['custom domain', '/docs/custom-domains'],
    ['slack', '/docs/notifications'],
    ['.env', '/docs/environment-variables'],
    ['api token', '/docs/api-tokens'],
    ['node.js', '/docs/frameworks/nodejs'],
    ['python', '/docs/frameworks/django'],
    ['site not working', '/docs/troubleshooting'],
    ['is it free', '/docs/faq'],
    ['zip', '/docs/deploy-html'],
    // Questions with words no single page lists still find the closest page.
    ['delete wordpress site', '/docs/delete-project'],
    ['deploy react app', '/docs/frameworks/react'],
    ['env variables django', '/docs/environment-variables'],
    ['502 bad gateway', '/docs/troubleshooting'],
    ['how to add custom domain to my wordpress', '/docs/custom-domains'],
    ['change password', '/docs/wordpress'],
    // Word endings, joined names, typos, and half-typed words.
    ['redeploying', '/docs/troubleshooting'],
    ['statuses', '/docs/troubleshooting'],
    ['nextjs', '/docs/frameworks/nextjs'],
    ['nodejs', '/docs/frameworks/nodejs'],
    ['domian', '/docs/custom-domains'],
    ['deletin', '/docs/delete-project'],
  ])('puts the right page first for "%s"', (query, href) => {
    expect(searchDocs(query)?.[0]?.href).toBe(href);
  });

  it('leaves out pages that only share a common word with the question', () => {
    expect(searchDocs('delete wordpress site')?.map((page) => page.href)).not.toContain('/docs/notifications');
    expect(searchDocs('deploy react app')?.length).toBeLessThan(5);
  });

  it('does not match a word inside a different one', () => {
    for (const [query, wrong] of [['notes', '/docs/notifications'], ['notes', '/docs/troubleshooting'], ['ports', '/docs/project-hub'], ['notes', '/docs/frameworks/nodejs']]) {
      expect(searchDocs(query)?.map((page) => page.href)).not.toContain(wrong);
    }
  });

  it('does not take JavaScript for Java', () => {
    expect(searchDocs('javascript')?.map((page) => page.href)).not.toContain('/docs/frameworks/java');
  });

  it('waits for a real word, and finds nothing for nonsense', () => {
    expect(searchDocs('')).toBeNull();
    expect(searchDocs('how do i')).toBeNull();
    expect(searchDocs('s')).toBeNull();
    expect(searchDocs('qwxzy')).toEqual([]);
  });

  it('covers every docs page, each with search words', () => {
    const items = NAV_SECTIONS.flatMap((section) => section.items as readonly { href: string; keywords: string }[]);
    const hrefs = items.map((item) => item.href);
    const docsDir = path.join(process.cwd(), 'src/app/docs');
    const pages = fs.readdirSync(docsDir).filter((name) => fs.existsSync(path.join(docsDir, name, 'page.tsx')));
    expect(pages.length).toBeGreaterThan(15);
    for (const name of pages) expect(hrefs).toContain(`/docs/${name}`);
    for (const item of items) expect(item.keywords.trim()).not.toBe('');
  });
});

describe('DocsSearch', () => {
  beforeEach(() => push.mockClear());

  it('lists matches, announces how many, and clears when one is chosen', () => {
    render(<DocsSearch />);
    expect(screen.queryByRole('list')).toBeNull();
    type('slack');
    expect(screen.getByRole('status').textContent).toBe('1 page found');
    const link = screen.getByRole('link', { name: /Notifications/ });
    expect(link.getAttribute('href')).toBe('/docs/notifications');
    link.addEventListener('click', (e) => e.preventDefault());
    fireEvent.click(link);
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('opens the first match on Enter, and does nothing without one', () => {
    render(<DocsSearch />);
    type('qwxzy');
    fireEvent.submit(screen.getByRole('search'));
    expect(push).not.toHaveBeenCalled();
    type('remove site');
    fireEvent.submit(screen.getByRole('search'));
    expect(push).toHaveBeenCalledWith('/docs/delete-project');
  });

  it.each([['⌘K', { metaKey: true }], ['Ctrl+K', { ctrlKey: true }]])('jumps to the box on %s, but not on a plain k', (_name, modifier) => {
    render(<DocsSearch />);
    const box = screen.getByRole('searchbox');
    expect(fireEvent.keyDown(document.body, { key: 'k' })).toBe(true);
    expect(document.activeElement).not.toBe(box);
    // false: the browser's own shortcut was cancelled.
    expect(fireEvent.keyDown(document.body, { key: 'k', ...modifier })).toBe(false);
    expect(document.activeElement).toBe(box);
  });

  it('moves between the box and the results with the arrow keys', () => {
    render(<DocsSearch />);
    const box = screen.getByRole('searchbox');
    box.focus();
    type('python');
    const links = screen.getAllByRole('link');
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(links[0]);
    fireEvent.keyDown(links[0], { key: 'ArrowDown' });
    expect(document.activeElement).toBe(links[1]);
    fireEvent.keyDown(links[1], { key: 'ArrowUp' });
    fireEvent.keyDown(links[0], { key: 'ArrowUp' });
    expect(document.activeElement).toBe(box);
    fireEvent.keyDown(links[0], { key: 'Escape' });
    expect(document.activeElement).toBe(box);
    expect((box as HTMLInputElement).value).toBe('');
  });

  it('points to the FAQ and videos when nothing matches, and Escape clears the box', () => {
    render(<DocsSearch />);
    type('qwxzy');
    expect(screen.getByRole('status').textContent).toBe('Nothing found');
    expect(screen.getByRole('link', { name: 'FAQ' }).getAttribute('href')).toBe('/docs/faq');
    expect(screen.getByRole('link', { name: 'Video tutorials' }).getAttribute('href')).toBe('/docs/videos');
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
  });
});
