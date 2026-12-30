'use client';

import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Input } from '@/components/ui/input';
import { NAV_SECTIONS } from '@/components/docs/docs-sidebar';
import { cn } from '@/lib/utils';

const MAX_RESULTS = 8;

/** Words people type in a question that say nothing about the page they want. */
const FILLER = new Set('a an and are can do does for from how i in is it me my of on or our the this to we what when where which why with you your entrify'.split(' '));

/** Splits on anything but letters and digits: "Next.js" → ["next", "js"]. */
function toWords(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** Each whitespace-separated chunk with its punctuation dropped, so "nextjs" finds "Next.js". */
function toJoinedWords(text: string): string[] {
  return text.toLowerCase().split(/\s+/).map((chunk) => chunk.replace(/[^\p{L}\p{N}]+/gu, '')).filter((word) => word.length > 2);
}

/** Endings to drop, each with the shortest word it may leave: "notes" becomes "note", not "not"; "logs" becomes "log". */
const ENDINGS: readonly (readonly [ending: string, minLeft: number])[] = [['ing', 4], ['ed', 4], ['es', 4], ['s', 3], ['e', 4]];

/** Drops one common ending so "deleting", "deleted" and "delete" compare equal. */
function stem(word: string): string {
  const match = ENDINGS.find(([ending, minLeft]) => word.endsWith(ending) && word.length - ending.length >= minLeft);
  return match ? word.slice(0, -match[0].length) : word;
}

/** True when one letter is changed, added, removed, or two neighbours swapped ("domian" ↔ "domain"). */
function oneEditApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1 || a === b) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length === b.length) {
    return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  }
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  return long.slice(i + 1) === short.slice(i);
}

interface Term {
  raw: string;
  stem: string;
}

const toTerms = (words: readonly string[]): Term[] => [...new Set(words)].map((raw) => ({ raw, stem: stem(raw) }));

const PAGES = NAV_SECTIONS.flatMap((section) =>
  section.items.map(({ href, label, keywords }) => ({
    href,
    label,
    section: section.title,
    labelTerms: toTerms([...toWords(label), ...toJoinedWords(label)]),
    terms: toTerms([...toWords(`${label} ${section.title} ${keywords}`), ...toJoinedWords(`${label} ${keywords}`)]),
  })),
);

export type DocsPage = (typeof PAGES)[number];

const EXACT = 3;
const PREFIX = 2;
const TYPO = 1;
const LABEL_WEIGHT = 3;
const MIN_TYPO_LENGTH = 5;
/** Results scoring under this share of the best one only matched a common word ("site", "app"), so they are left out. */
const MIN_SHARE_OF_BEST = 0.3;

/**
 * How well one typed word matches a list: same word (endings aside), the start of one (while typing),
 * or one typo away. Only the word as typed counts as a start, so "notes" (stem "not") never finds "notifications".
 */
function strength(terms: readonly Term[], typed: Term): number {
  let best = 0;
  for (const term of terms) {
    if (term.stem === typed.stem || term.raw === typed.raw) return EXACT;
    if (term.raw.startsWith(typed.raw)) best = PREFIX;
    else if (best === 0 && typed.stem.length >= MIN_TYPO_LENGTH && oneEditApart(term.stem, typed.stem)) best = TYPO;
  }
  return best;
}

/**
 * Pages ranked by how well they match: a word in the page name counts most, and a rare word
 * ("delete") counts more than one most pages mention ("site"). A page needs only one matching
 * word, so a question with extra words still finds it.
 * Null when there is nothing to look for yet (empty, filler words only, or single letters).
 * @example searchDocs('delete wordpress site')?.[0]?.href // '/docs/delete-project'
 */
export function searchDocs(query: string): DocsPage[] | null {
  const typed = toTerms(toWords(query).filter((word) => word.length > 1 && !FILLER.has(word)));
  if (typed.length === 0) return null;
  // strengths[page][word]
  const strengths = PAGES.map((page) =>
    typed.map((word) => Math.max(strength(page.labelTerms, word) * LABEL_WEIGHT, strength(page.terms, word))),
  );
  const rarity = typed.map((_, w) => {
    const pagesWithWord = strengths.filter((row) => row[w] > 0).length;
    return pagesWithWord === 0 ? 0 : Math.log(1 + PAGES.length / pagesWithWord);
  });
  return PAGES.map((page, order) => {
    const row = strengths[order];
    return {
      page,
      order,
      matched: row.filter((value) => value > 0).length,
      score: row.reduce((sum, value, w) => sum + value * rarity[w], 0),
    };
  })
    .filter((hit) => hit.matched > 0)
    .sort((a, b) => b.score - a.score || b.matched - a.matched || a.order - b.order)
    .filter((hit, _i, hits) => hit.score >= hits[0].score * MIN_SHARE_OF_BEST)
    .slice(0, MAX_RESULTS)
    .map((hit) => hit.page);
}

const noSubscribe = (): (() => void) => () => {};
const shortcutLabel = (): string => (/Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘K' : 'Ctrl K');

const LINK_CLASS = 'block rounded-md px-2 py-1.5 hover:bg-muted/50 focus:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function DocsSearch({ className }: { className?: string }): React.ReactElement {
  const router = useRouter();
  const inputId = useId();
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  // Empty on the server, which cannot know the visitor's keyboard.
  const shortcut = useSyncExternalStore(noSubscribe, shortcutLabel, () => '');
  const results = searchDocs(query);
  const clear = (): void => setQuery('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'k') return;
      e.preventDefault();
      // The layout has a phone and a desktop box; the browser ignores focus() on the hidden one.
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <form
      role="search"
      className={cn('text-sm', className)}
      onSubmit={(e) => {
        e.preventDefault();
        if (!results?.length) return;
        router.push(results[0].href);
        clear();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          clear();
          inputRef.current?.focus();
          return;
        }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        // Up and down move between the box and each result link; Enter on a link opens it.
        const stops: HTMLElement[] = [...(inputRef.current ? [inputRef.current] : []), ...e.currentTarget.querySelectorAll('a')];
        const at = stops.indexOf(document.activeElement as HTMLElement);
        const next = stops[at + (e.key === 'ArrowDown' ? 1 : -1)];
        if (!next) return;
        e.preventDefault();
        next.focus();
      }}
    >
      <label htmlFor={inputId} className="sr-only">Search the docs</label>
      <div className="relative">
        <Input
          ref={inputRef}
          id={inputId}
          type="search"
          autoComplete="off"
          aria-keyshortcuts="Meta+K Control+K"
          placeholder="Search the docs"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {shortcut && !query && (
          <kbd
            aria-hidden="true"
            className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 rounded border bg-muted px-1.5 font-sans text-xs text-muted-foreground lg:block"
          >
            {shortcut}
          </kbd>
        )}
      </div>
      <p role="status" className="sr-only">
        {results && (results.length === 0 ? 'Nothing found' : `${results.length} ${results.length === 1 ? 'page' : 'pages'} found`)}
      </p>
      {results && (
        <div className="mt-2 rounded-md border p-1">
          {results.length > 0 ? (
            <ul aria-label="Search results">
              {results.map((page) => (
                <li key={page.href}>
                  <Link href={page.href} onClick={clear} className={LINK_CLASS}>
                    <span className="block font-medium">{page.label}</span>
                    <span className="block text-xs text-muted-foreground">{page.section}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <>
              <p className="px-2 py-1.5 text-muted-foreground">Nothing found. Try another word, or look here:</p>
              <Link href="/docs/faq" onClick={clear} className={LINK_CLASS}>FAQ</Link>
              <Link href="/docs/videos" onClick={clear} className={LINK_CLASS}>Video tutorials</Link>
            </>
          )}
        </div>
      )}
    </form>
  );
}
