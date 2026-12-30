import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FRAMEWORK_CONFIG } from '@/components/ui/framework-logo';
import { showcaseService } from '@/services/showcase/showcase.service';
import { TAG_LABELS, type ShowcaseTag } from '@/lib/showcase-tags';
import { showcaseRepository } from '@/repositories/showcase.repository';
import { getSessionFromCookies } from '@/lib/get-session';
import { SITE_URL, jsonLdScriptProps } from '@/lib/json-ld';
import { MAIN_CONTENT_ID } from '@/lib/main-content';
import { formatDate } from '@/lib/utils';
import { ArrowLeft, BadgeCheck, Check, ExternalLink, Github, Globe, Mail } from 'lucide-react';
import { HUB_CHECKS, authorName } from '@/lib/hub-checks';

interface PageProps {
  params: Promise<{ slug: string }>;
}

export const revalidate = 30;

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const showcase = await showcaseRepository.findBySlug(slug);
  if (!showcase) return {};

  const base = SITE_URL;
  return {
    title: showcase.project.name,
    description: showcase.shortDescription,
    openGraph: {
      title: showcase.project.name,
      description: showcase.shortDescription,
      url: `${base}/explore/${slug}`,
      type: 'website',
    },
    alternates: { canonical: `${base}/explore/${slug}` },
  };
}

export default async function ExploreToolPage({ params }: PageProps) {
  const { slug } = await params;

  const [session, showcaseResult] = await Promise.all([
    getSessionFromCookies(),
    showcaseService.getPublicBySlug(slug).catch(() => null),
  ]);

  const showcase = showcaseResult;
  if (!showcase) notFound();

  const fw = showcase.project.type as keyof typeof FRAMEWORK_CONFIG;
  const config = FRAMEWORK_CONFIG[fw] ?? FRAMEWORK_CONFIG.STATIC;
  const { Logo } = config;
  const author = authorName(showcase.project.user);
  const authorHandle = showcase.project.user.handle;
  const byline = authorHandle
    ? <Link href={`/u/${authorHandle}`} className="underline-offset-4 hover:underline">{author}</Link>
    : author;

  const base = SITE_URL;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: showcase.project.name,
    description: showcase.shortDescription,
    applicationCategory: 'WebApplication',
    operatingSystem: 'Web',
    ...(showcase.liveUrl ? { url: showcase.liveUrl } : {}),
    ...(showcase.publishedAt ? { datePublished: showcase.publishedAt.toISOString() } : {}),
    author: { '@type': 'Person', name: author, ...(authorHandle ? { url: `${base}/u/${authorHandle}` } : {}) },
    sameAs: `${base}/explore/${showcase.project.slug}`,
  };

  return (
    <div className="min-h-screen bg-background">
      <script {...jsonLdScriptProps(jsonLd)} />
      {/* Header */}
      <header className="border-b bg-background/80 backdrop-blur-xs sticky top-0 z-10">
        <div className="max-w-3xl mx-auto px-4 py-4 flex items-center justify-between gap-4">
          <Link href="/explore" className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors">
            <ArrowLeft className="h-4 w-4" />
            Explore
          </Link>
          <Link href="/" className="text-sm font-semibold tracking-tight">
            Entrify
          </Link>
          {session ? (
            <Link href="/dashboard">
              <div className="flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium hover:bg-muted transition-colors">
                <div className="h-5 w-5 rounded-full bg-primary/20 flex items-center justify-center text-primary font-bold text-xs shrink-0">
                  {session.email[0].toUpperCase()}
                </div>
                <span className="hidden sm:block max-w-[120px] truncate">{session.email.split('@')[0]}</span>
              </div>
            </Link>
          ) : (
            <Button variant="outline" size="sm" asChild>
              <Link href="/login">Sign in</Link>
            </Button>
          )}
        </div>
      </header>

      <main id={MAIN_CONTENT_ID} tabIndex={-1} className="max-w-3xl mx-auto px-4 py-12 space-y-8 scroll-mt-20 focus:outline-hidden">
        <p className="inline-flex items-center gap-1.5 rounded-full border border-green-500/30 bg-green-50/50 px-3 py-1 text-xs font-medium text-green-700 dark:bg-green-950/20 dark:text-green-400">
          <BadgeCheck className="h-3.5 w-3.5" aria-hidden />Verified by Entri
        </p>

        {/* Tool header */}
        <div className="flex items-start gap-4">
          <div className="shrink-0 mt-1">
            <Logo size={40} />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <h1 className="text-2xl font-bold tracking-tight">{showcase.project.name}</h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
              <span>by {byline}</span>
              <span>&middot;</span>
              <span>{config.label}</span>
              {showcase.viewCount > 0 && (
                <>
                  <span>&middot;</span>
                  <span>{showcase.viewCount.toLocaleString()} view{showcase.viewCount !== 1 ? 's' : ''}</span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Tags */}
        <div className="flex flex-wrap gap-2">
          {showcase.tags.map((t) => (
            <Link key={t} href={`/explore?tag=${t}`}>
              <Badge variant="secondary" className="text-xs px-3 py-1 cursor-pointer hover:bg-secondary/80">
                {TAG_LABELS[t as ShowcaseTag] ?? t}
              </Badge>
            </Link>
          ))}
        </div>

        {/* Description */}
        <p className="text-base text-foreground leading-relaxed">
          {showcase.shortDescription}
        </p>

        {/* Action buttons */}
        <div className="flex flex-wrap gap-3">
          {showcase.liveUrl && (
            <Button asChild>
              <a href={showcase.liveUrl} target="_blank" rel="noopener noreferrer">
                <Globe className="mr-2 h-4 w-4" />
                Visit Tool
                <ExternalLink className="ml-2 h-3.5 w-3.5" />
              </a>
            </Button>
          )}
          {showcase.repoUrl && (
            <Button variant="outline" asChild>
              <a href={showcase.repoUrl} target="_blank" rel="noopener noreferrer">
                <Github className="mr-2 h-4 w-4" />
                Source
                <ExternalLink className="ml-2 h-3.5 w-3.5" />
              </a>
            </Button>
          )}
          {showcase.contactUrl && (
            <Button variant="ghost" asChild>
              <a href={showcase.contactUrl} target="_blank" rel="noopener noreferrer">
                <Mail className="mr-2 h-4 w-4" />
                Contact
              </a>
            </Button>
          )}
        </div>

        {/* Mentor checks */}
        <section aria-labelledby="checks-heading" className="rounded-xl border p-5 space-y-3">
          <div>
            <h2 id="checks-heading" className="text-sm font-semibold">Checked by a mentor</h2>
            {showcase.verifiedAt && (
              <p className="text-sm text-muted-foreground">
                {showcase.verifiedBy ? `${showcase.verifiedBy} verified` : 'Verified by Entri'} on {formatDate(showcase.verifiedAt)}.
              </p>
            )}
          </div>
          <ul className="grid gap-3 sm:grid-cols-2">
            {HUB_CHECKS.filter((c) => showcase.reviewChecks.includes(c.key)).map((c) => (
              <li key={c.key} className="flex items-start gap-2 text-sm">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-green-600" aria-hidden />
                <span>
                  <span className="block font-medium">{c.label}</span>
                  <span className="block text-xs text-muted-foreground">{c.hint}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>

        {/* Meta card */}
        <div className="rounded-xl border bg-muted/30 p-5 space-y-3">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Details</p>
          <div className="grid gap-3 sm:grid-cols-2 text-sm">
            <div>
              <p className="text-xs text-muted-foreground mb-0.5">Framework</p>
              <div className="flex items-center gap-2">
                <Logo size={16} />
                <span>{config.label}</span>
              </div>
            </div>
            <div>
              <p className="text-xs text-muted-foreground mb-0.5">Built by</p>
              <span>{byline}</span>
            </div>
            {showcase.publishedAt && (
              <div>
                <p className="text-xs text-muted-foreground mb-0.5">Published</p>
                <span>
                  {formatDate(showcase.publishedAt)}
                </span>
              </div>
            )}
          </div>
        </div>

      </main>
    </div>
  );
}
