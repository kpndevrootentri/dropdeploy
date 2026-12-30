import { cache } from 'react';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { Badge } from '@/components/ui/badge';
import { CopyLinkButton } from '@/components/features/copy-link-button';
import { ProjectCard } from '@/components/features/explore-grid';
import { HubHeader } from '@/components/features/hub-header';
import { courseService } from '@/services/course';
import { showcaseService } from '@/services/showcase/showcase.service';
import { TAG_LABELS, type ShowcaseTag } from '@/lib/showcase-tags';
import { authorName } from '@/lib/hub-checks';
import { getSessionFromCookies } from '@/lib/get-session';
import { SITE_URL } from '@/lib/json-ld';
import { MAIN_CONTENT_ID } from '@/lib/main-content';
import { NotFoundError } from '@/lib/errors';

interface PageProps {
  params: Promise<{ handle: string }>;
}

/** Shared by the metadata and the page (one query per request). Only "no such portfolio" becomes a 404; other errors propagate, so an outage is never shown as a 404. */
const load = cache((handle: string) =>
  showcaseService.getPortfolio(handle).catch((err: unknown) => {
    if (err instanceof NotFoundError) return null;
    throw err;
  }),
);

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { handle } = await params;
  const portfolio = await load(handle);
  if (!portfolio) return {};
  const name = authorName(portfolio);
  const url = `${SITE_URL}/u/${portfolio.handle}`;
  const description = portfolio.bio ?? `Projects by ${name}, each verified by a mentor.`;
  return {
    title: `${name}: portfolio`,
    description,
    openGraph: { title: `${name}: portfolio`, description, url, type: 'profile' },
    alternates: { canonical: url },
  };
}

/** A learner's public portfolio: shown only while they have turned on their public profile. */
export default async function PortfolioPage({ params }: PageProps) {
  const { handle } = await params;
  const portfolio = await load(handle);
  if (!portfolio) notFound();

  // Both for the header only.
  const [session, courses] = await Promise.all([getSessionFromCookies(), courseService.list()]);
  const name = authorName(portfolio);
  const initials = name.split(/[\s-]+/).filter(Boolean).slice(0, 2).map((w) => Array.from(w)[0].toUpperCase()).join('');
  // Skills: each tag with the projects that show it.
  const skills = new Map<string, string[]>();
  for (const item of portfolio.items) {
    for (const tag of item.tags) skills.set(tag, [...(skills.get(tag) ?? []), item.project.name]);
  }

  return (
    <div className="min-h-screen bg-background">
      <HubHeader hasCourses={courses.length > 0} session={session} />

      <main id={MAIN_CONTENT_ID} tabIndex={-1} className="max-w-5xl mx-auto px-4 py-12 space-y-10 scroll-mt-20 focus:outline-hidden">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex max-w-xl items-start gap-4">
            <span aria-hidden className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-secondary text-lg font-semibold text-secondary-foreground">
              {initials}
            </span>
            <div className="min-w-0 space-y-2">
              <h1 className="text-3xl font-bold tracking-tight break-words">{name}</h1>
              {portfolio.course && <p className="text-sm font-medium text-muted-foreground">{portfolio.course}</p>}
              {portfolio.bio && <p className="text-muted-foreground break-words">{portfolio.bio}</p>}
            </div>
          </div>
          <CopyLinkButton url={`${SITE_URL}/u/${portfolio.handle}`} label="Copy portfolio link" />
        </div>

        <section aria-labelledby="projects-heading" className="space-y-4">
          <h2 id="projects-heading" className="text-lg font-semibold">Verified projects</h2>
          {portfolio.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">No verified projects yet.</p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {portfolio.items.map((item) => <ProjectCard key={item.id} item={item} />)}
            </div>
          )}
        </section>

        {skills.size > 0 && (
          <section aria-labelledby="skills-heading" className="space-y-4">
            <h2 id="skills-heading" className="text-lg font-semibold">Skills and where to see them</h2>
            <dl className="grid gap-3 sm:grid-cols-2">
              {[...skills].map(([tag, projects]) => (
                <div key={tag} className="rounded-lg border p-3">
                  <dt><Badge variant="secondary" className="text-xs font-normal">{TAG_LABELS[tag as ShowcaseTag] ?? tag}</Badge></dt>
                  <dd className="mt-1 text-sm text-muted-foreground">{projects.join(', ')}</dd>
                </div>
              ))}
            </dl>
          </section>
        )}
      </main>
    </div>
  );
}
