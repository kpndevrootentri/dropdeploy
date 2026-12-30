'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { BadgeCheck, Loader2 } from 'lucide-react';
import type { ShowcaseWithProject } from '@/repositories/showcase.repository';
import { authorName } from '@/lib/hub-checks';

const PAGE_SIZE = 12;

interface ExploreGridProps {
  initialItems: ShowcaseWithProject[];
  initialTotal: number;
  tag?: string;
  q?: string;
  cohortId?: string;
  /** Course slug. */
  course?: string;
}

/** A project on the hub: Explore, course pages and portfolios. */
export function ProjectCard({ item }: { item: ShowcaseWithProject }): React.ReactElement {
  return (
    <Link
      href={`/explore/${item.project.slug}`}
      className="group min-w-0 rounded-xl border bg-card p-5 flex flex-col gap-4 hover:shadow-md hover:border-primary/40 transition-all"
    >
      <div className="flex items-start gap-3">
        <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-secondary text-lg font-semibold text-secondary-foreground">
          {Array.from(item.project.name)[0]?.toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-sm truncate group-hover:text-primary transition-colors">{item.project.name}</p>
          <p className="text-xs text-muted-foreground truncate">by {authorName(item.project.user)}</p>
          {item.course && <p className="text-xs text-muted-foreground truncate">{item.course.name}</p>}
        </div>
      </div>
      <p className="text-sm text-muted-foreground line-clamp-2">{item.shortDescription}</p>
      <p className="mt-auto inline-flex items-center gap-1 text-xs text-green-700 dark:text-green-400">
        <BadgeCheck className="h-3.5 w-3.5" aria-hidden />Verified by Entri
      </p>
    </Link>
  );
}

/** Keeps the pages it has loaded: give it a `key` that changes with the filters. */
export function ExploreGrid({ initialItems, initialTotal, tag, q, cohortId, course }: ExploreGridProps) {
  const [items, setItems] = useState(initialItems);
  const [total, setTotal] = useState(initialTotal);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const skipRef = useRef(initialItems.length);

  const hasMore = items.length < total;

  const loadMore = useCallback(async () => {
    if (loading || !hasMore) return;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        skip: String(skipRef.current),
        take: String(PAGE_SIZE),
        ...(tag ? { tag } : {}),
        ...(q ? { q } : {}),
        ...(cohortId ? { cohortId } : {}),
        ...(course ? { course } : {}),
      });
      const res = await fetch(`/api/showcase?${params.toString()}`);
      const data = await res.json() as {
        success: boolean;
        data?: { items: ShowcaseWithProject[]; total: number; hasMore: boolean };
        error?: { message: string };
      };
      if (!res.ok || !data.success || !data.data) {
        setError(data.error?.message ?? 'Failed to load more projects');
        return;
      }
      setItems((prev) => [...prev, ...data.data!.items]);
      setTotal(data.data.total);
      skipRef.current += data.data.items.length;
    } catch {
      setError('Failed to load more projects');
    } finally {
      setLoading(false);
    }
  }, [loading, hasMore, tag, q, cohortId, course]);

  // IntersectionObserver watches the sentinel div. Not after a failure: it is still in view, so it would retry forever.
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || error) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          void loadMore();
        }
      },
      { rootMargin: '200px' }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loadMore, error]);

  if (items.length === 0) {
    if (!tag && !q && !cohortId && !course) {
      return (
        <div className="text-center py-20 text-muted-foreground space-y-2">
          <p className="font-medium text-foreground">No projects here yet</p>
          <p className="text-sm">The first ones will appear as soon as a mentor has checked them.</p>
        </div>
      );
    }
    return (
      <div className="text-center py-20 text-muted-foreground space-y-2">
        <p className="text-4xl" aria-hidden>🔍</p>
        <p className="text-sm">No projects match your search.</p>
        <Button variant="ghost" size="sm" className="mt-2" asChild>
          <Link href="/explore">Clear filters</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((item) => <ProjectCard key={item.id} item={item} />)}
      </div>

      {/* Sentinel + feedback */}
      <div ref={sentinelRef} className="flex justify-center py-4">
        <div role="status">
          {loading && (
            <>
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden />
              <span className="sr-only">Loading more projects</span>
            </>
          )}
        </div>
        {error && (
          <div role="alert" className="flex items-center gap-3 text-sm text-muted-foreground">
            <span>{error}</span>
            <Button variant="ghost" size="sm" onClick={() => { void loadMore(); }}>Retry</Button>
          </div>
        )}
        {!loading && !error && !hasMore && items.length > PAGE_SIZE && (
          <p className="text-xs text-muted-foreground">All {total} projects loaded</p>
        )}
      </div>
    </div>
  );
}
