import { cache } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { ArrowLeft, BadgeCheck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { FRAMEWORK_CONFIG } from '@/components/ui/framework-logo';
import { CopyLinkButton } from '@/components/features/copy-link-button';
import { showcaseService } from '@/services/showcase/showcase.service';
import { TAG_LABELS, type ShowcaseTag } from '@/lib/showcase-tags';
import { authorName } from '@/lib/hub-checks';
import { SITE_URL } from '@/lib/json-ld';
import { MAIN_CONTENT_ID } from '@/lib/main-content';
import { NotFoundError } from '@/lib/errors';

interface PageProps {
  params: Promise<{ handle: string }>;
}

export const revalidate = 30;

/** Shared by the metadata and the page (one query per request). Only "no such portfolio" becomes a 404; other errors propagate, so an outage is never cached as a 404. */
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

  const name = authorName(portfolio);
  // Skills: each tag with the projects that show it.
  const skills = new Map<string, string[]>();
  for (const item of portfolio.items) {
    for (const tag of item.tags) skills.set(tag, [...(skills.get(tag) ?? []), item.project.name]);
  }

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
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2 max-w-xl">
            <h1 className="text-3xl font-bold tracking-tight">{name}</h1>
            {portfolio.course && <p className="text-sm font-medium text-muted-foreground">{portfolio.course}</p>}
            {portfolio.bio && <p className="text-muted-foreground">{portfolio.bio}</p>}
          </div>
          <CopyLinkButton url={`${SITE_URL}/u/${portfolio.handle}`} label="Copy portfolio link" />
        </div>

        <section aria-labelledby="projects-heading" className="space-y-4">
          <h2 id="projects-heading" className="text-lg font-semibold">Verified projects</h2>
          {portfolio.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">No verified projects yet.</p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {portfolio.items.map((item) => {
                const { Logo } = FRAMEWORK_CONFIG[item.project.type as keyof typeof FRAMEWORK_CONFIG] ?? FRAMEWORK_CONFIG.STATIC;
                return (
                  <Link
                    key={item.id}
                    href={`/explore/${item.project.slug}`}
                    className="group rounded-xl border bg-card p-5 flex flex-col gap-3 hover:shadow-md hover:border-primary/40 transition-all"
                  >
                    <div className="flex items-center gap-3">
                      <Logo size={28} />
                      <p className="font-semibold text-sm truncate group-hover:text-primary transition-colors">{item.project.name}</p>
                    </div>
                    <p className="text-sm text-muted-foreground line-clamp-2 flex-1">{item.shortDescription}</p>
                    <p className="inline-flex items-center gap-1 text-xs text-green-700 dark:text-green-400">
                      <BadgeCheck className="h-3.5 w-3.5" aria-hidden />Verified by Entri
                    </p>
                  </Link>
                );
              })}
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
