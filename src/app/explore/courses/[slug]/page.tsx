import { cache } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ExploreGrid } from '@/components/features/explore-grid';
import { courseService } from '@/services/course';
import { showcaseService } from '@/services/showcase/showcase.service';
import { SITE_URL } from '@/lib/json-ld';
import { MAIN_CONTENT_ID } from '@/lib/main-content';
import { NotFoundError } from '@/lib/errors';

interface PageProps {
  params: Promise<{ slug: string }>;
}

export const revalidate = 30;

/** Shared by the metadata and the page (one query per request). Only an unknown course becomes a 404; other errors propagate, so an outage is never cached as a 404. */
const load = cache((slug: string) =>
  courseService.getBySlug(slug).catch((err: unknown) => {
    if (err instanceof NotFoundError) return null;
    throw err;
  }),
);

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const course = await load(slug);
  if (!course) return {};
  const url = `${SITE_URL}/explore/courses/${course.slug}`;
  const description = course.description ?? `Projects built by ${course.name} learners, each verified by a mentor.`;
  return { title: course.name, description, openGraph: { title: course.name, description, url, type: 'website' }, alternates: { canonical: url } };
}

/** A course page: what it is, and its learners' verified projects. */
export default async function CoursePage({ params }: PageProps) {
  const { slug } = await params;
  const course = await load(slug);
  if (!course) notFound();
  const { items, total } = await showcaseService.getPublished({ skip: 0, take: 12, courseId: course.id });

  const enquire = course.entriUrl && (
    <Button asChild>
      <a href={course.entriUrl} target="_blank" rel="noopener noreferrer">
        Enquire about this course<ExternalLink className="ml-2 h-3.5 w-3.5" aria-hidden />
      </a>
    </Button>
  );

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b bg-background/80 backdrop-blur-xs sticky top-0 z-10">
        <div className="max-w-5xl mx-auto px-4 py-4 flex items-center justify-between gap-4">
          <Link href="/explore" className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors">
            <ArrowLeft className="h-4 w-4" />
            Explore
          </Link>
          <Link href="/" className="text-sm font-semibold tracking-tight">Entrify</Link>
        </div>
      </header>

      <main id={MAIN_CONTENT_ID} tabIndex={-1} className="max-w-5xl mx-auto px-4 py-12 space-y-10 scroll-mt-20 focus:outline-hidden">
        <div className="space-y-4 text-center">
          <h1 className="text-3xl font-bold tracking-tight">{course.name}</h1>
          {course.description && <p className="text-muted-foreground max-w-xl mx-auto whitespace-pre-line">{course.description}</p>}
          {enquire}
        </div>

        <section aria-labelledby="built-heading" className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="built-heading" className="text-lg font-semibold">Built by our learners</h2>
            {total > 0 && (
              <Link href={`/explore?course=${course.slug}`} className="text-sm text-muted-foreground underline-offset-4 hover:underline">
                See all projects
              </Link>
            )}
          </div>
          {total === 0 ? (
            <p className="text-sm text-muted-foreground">Verified projects from this course will appear here.</p>
          ) : (
            <ExploreGrid initialItems={items} initialTotal={total} course={course.slug} />
          )}
        </section>

        {enquire && <div className="text-center">{enquire}</div>}
      </main>
    </div>
  );
}
