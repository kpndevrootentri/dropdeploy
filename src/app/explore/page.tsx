import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { showcaseService } from '@/services/showcase/showcase.service';
import { cohortService } from '@/services/cohort';
import { courseService } from '@/services/course';
import { SHOWCASE_TAGS, TAG_LABELS, type ShowcaseTag } from '@/lib/showcase-tags';
import { ExploreGrid } from '@/components/features/explore-grid';
import { HubHeader } from '@/components/features/hub-header';
import { authorName } from '@/lib/hub-checks';
import { getSessionFromCookies } from '@/lib/get-session';
import { MAIN_CONTENT_ID } from '@/lib/main-content';
import { BadgeCheck, Search } from 'lucide-react';

interface PageProps {
  /** A parameter repeated in the URL arrives as an array. */
  searchParams: Promise<Partial<Record<'tag' | 'q' | 'cohortId' | 'course', string | string[]>>>;
}

/** An /explore link that keeps only the filters that are set. */
function exploreHref(params: Record<string, string | undefined>): string {
  const query = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1])).toString();
  return query ? `/explore?${query}` : '/explore';
}

export const metadata: Metadata = {
  title: 'Explore projects by Entri learners',
  description:
    'Browse live projects built by Entri learners. Open and use any of them; each one is checked by a mentor before it appears.',
  alternates: { canonical: '/explore' },
};

export default async function ExplorePage({ searchParams }: PageProps) {
  const params = await searchParams;
  const [tag, q, requestedCohort, requestedCourse] = [params.tag, params.q, params.cohortId, params.course].map((v) => (Array.isArray(v) ? v[0] : v));
  const session = await getSessionFromCookies();
  // Batch names are internal: only admins and mentors get the filter (GET /api/showcase checks it the same way).
  const { cohorts, cohortId } = await cohortService.exploreFilter(session?.mustResetPassword ? null : session, requestedCohort);

  const courses = await courseService.list();
  const course = courses.find((c) => c.slug === requestedCourse);

  const { items: initialItems, total: initialTotal } = requestedCourse && !course
    ? { items: [], total: 0 }
    : await showcaseService.getPublished({ skip: 0, take: 12, tag, q, cohortId, courseId: course?.id });

  // The list puts featured entries first, newest first, so with no filter the first item is the project of the month.
  const featured = !tag && !q && !cohortId && !requestedCourse && initialItems[0]?.featured ? initialItems[0] : null;
  const addHref = session ? '/dashboard' : '/login';

  return (
    <div className="min-h-screen bg-background">
      <HubHeader hasCourses={courses.length > 0} session={session} />

      <main id={MAIN_CONTENT_ID} tabIndex={-1} className="max-w-5xl mx-auto px-4 py-12 space-y-10 scroll-mt-20 focus:outline-hidden">
        {/* Hero */}
        <div className="space-y-4 text-center">
          <h1 className="text-3xl font-bold tracking-tight">Real projects, built by Entri learners</h1>
          <p className="text-muted-foreground max-w-md mx-auto">
            Open any project and use it. Each one is checked by a mentor before it appears here.
          </p>
          <div className="flex flex-wrap justify-center gap-3 pt-1">
            <Button size="sm" asChild>
              <a href="#projects">Browse projects</a>
            </Button>
            <Button size="sm" variant="outline" asChild>
              <Link href={addHref}>Add your project</Link>
            </Button>
          </div>
        </div>

        {featured && (
          <Link
            href={`/explore/${featured.project.slug}`}
            className="group block rounded-xl border border-primary/20 bg-primary/5 p-6 space-y-2 hover:border-primary/40 transition-colors"
          >
            <p className="text-xs font-medium uppercase tracking-wider text-foreground/80">Project of the month</p>
            <h2 className="text-xl font-semibold tracking-tight break-words group-hover:underline underline-offset-4">{featured.project.name}</h2>
            <p className="text-sm text-foreground/80">
              by {authorName(featured.project.user)}{featured.course && `, ${featured.course.name}`}
            </p>
            <p className="break-words">{featured.shortDescription}</p>
            <p className="inline-flex items-center gap-1 text-xs text-green-700 dark:text-green-400">
              <BadgeCheck className="h-3.5 w-3.5" aria-hidden />Verified by Entri
            </p>
          </Link>
        )}

        {/* Search + filters */}
        <div className="space-y-4">
          <form method="GET" className="relative max-w-sm mx-auto">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
            <input
              name="q"
              defaultValue={q ?? ''}
              placeholder="Search projects or learners"
              aria-label="Search projects or learners"
              className="w-full rounded-md border bg-background pl-9 pr-3 py-2 text-base md:text-sm focus:outline-hidden focus:ring-2 focus:ring-ring"
            />
            {tag && <input type="hidden" name="tag" value={tag} />}
            {cohortId && <input type="hidden" name="cohortId" value={cohortId} />}
            {course && <input type="hidden" name="course" value={course.slug} />}
          </form>

          {cohorts.length > 0 && (
            <form method="GET" className="flex flex-wrap items-center justify-center gap-2 text-sm">
              {tag && <input type="hidden" name="tag" value={tag} />}
              {q && <input type="hidden" name="q" value={q} />}
              {course && <input type="hidden" name="course" value={course.slug} />}
              <label htmlFor="explore-batch" className="text-muted-foreground">Batch</label>
              <select
                id="explore-batch"
                name="cohortId"
                defaultValue={cohortId ?? ''}
                className="rounded-md border bg-background px-2 py-1.5 text-base md:text-sm focus:outline-hidden focus:ring-2 focus:ring-ring"
              >
                <option value="">All batches</option>
                {cohorts.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <Button type="submit" variant="outline" size="sm">Filter</Button>
            </form>
          )}

          {courses.length > 0 && (
            <nav id="courses" aria-label="Courses" className="scroll-mt-24 flex flex-wrap items-center justify-center gap-2 text-sm">
              <span className="text-muted-foreground">Course</span>
              <Link href={exploreHref({ tag, q, cohortId })} aria-current={!course || undefined}>
                <Badge variant={!course ? 'default' : 'outline'} className="cursor-pointer px-3 py-1 text-xs">All courses</Badge>
              </Link>
              {courses.map((c) => (
                <Link key={c.id} href={exploreHref({ tag, q, cohortId, course: c.slug })} aria-current={course?.id === c.id || undefined}>
                  <Badge variant={course?.id === c.id ? 'default' : 'outline'} className="cursor-pointer px-3 py-1 text-xs">{c.name}</Badge>
                </Link>
              ))}
              {course && (
                <Link href={`/explore/courses/${course.slug}`} className="text-xs text-muted-foreground underline-offset-4 hover:underline">
                  About this course
                </Link>
              )}
            </nav>
          )}

          <div className="flex flex-wrap gap-2 justify-center">
            <Link href={exploreHref({ q, cohortId, course: course?.slug })} aria-current={!tag || undefined}>
              <Badge variant={!tag ? 'default' : 'outline'} className="cursor-pointer px-3 py-1 text-xs">
                All
              </Badge>
            </Link>
            {SHOWCASE_TAGS.map((t) => (
              <Link key={t} href={exploreHref({ tag: t, q, cohortId, course: course?.slug })} aria-current={tag === t || undefined}>
                <Badge
                  variant={tag === t ? 'default' : 'outline'}
                  className="cursor-pointer px-3 py-1 text-xs"
                >
                  {TAG_LABELS[t]}
                </Badge>
              </Link>
            ))}
          </div>
        </div>

        <section id="projects" aria-label="Projects" className="scroll-mt-24 space-y-10">
          {initialTotal > 0 && (
            <p className="text-sm text-muted-foreground text-center">
              {`${initialTotal} project${initialTotal !== 1 ? 's' : ''}${tag ? ` in ${TAG_LABELS[tag as ShowcaseTag] ?? tag}` : ''}`}
            </p>
          )}

          {/* Grid with infinite scroll, a new one for each filter set, so a late page never lands in another list.
              An unknown course is still a filter, so the empty grid offers to clear it. */}
          <ExploreGrid
            key={JSON.stringify([tag, q, cohortId, requestedCourse])}
            initialItems={initialItems}
            initialTotal={initialTotal}
            tag={tag}
            q={q}
            cohortId={cohortId}
            course={requestedCourse}
          />
        </section>

        <section aria-labelledby="add-heading" className="rounded-xl border bg-muted/30 p-8 space-y-3 text-center">
          <h2 id="add-heading" className="text-lg font-semibold">Learning with Entri?</h2>
          <p className="text-sm text-muted-foreground">Add your project, get it checked by your mentor, and show it here.</p>
          <Button size="sm" asChild>
            <Link href={addHref}>Add your project</Link>
          </Button>
        </section>
      </main>
    </div>
  );
}
