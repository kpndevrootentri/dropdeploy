import type { MetadataRoute } from 'next';
import { showcaseRepository } from '@/repositories/showcase.repository';
import { courseRepository } from '@/repositories/course.repository';
import { generateStaticParams as frameworkParams } from '@/app/docs/frameworks/[slug]/page';
import { SITE_URL } from '@/lib/json-ld';

const DOCS_PAGES: { path: string; priority: number }[] = [
  { path: '/docs', priority: 0.8 },
  { path: '/docs/deploy-html', priority: 0.8 },
  { path: '/docs/claude-desktop', priority: 0.8 },
  { path: '/docs/claude-code', priority: 0.8 },
  { path: '/docs/mcp', priority: 0.8 },
  { path: '/docs/cli', priority: 0.7 },
  { path: '/docs/api-tokens', priority: 0.7 },
  { path: '/docs/faq', priority: 0.8 },
  { path: '/docs/getting-started', priority: 0.8 },
  { path: '/docs/videos', priority: 0.7 },
  { path: '/docs/troubleshooting', priority: 0.7 },
  { path: '/docs/environment-variables', priority: 0.6 },
  { path: '/docs/custom-domains', priority: 0.6 },
  { path: '/docs/delete-project', priority: 0.6 },
  { path: '/docs/project-hub', priority: 0.6 },
  { path: '/docs/mentors', priority: 0.6 },
  { path: '/docs/wordpress', priority: 0.8 },
  { path: '/docs/git-setup', priority: 0.6 },
  { path: '/docs/notifications', priority: 0.6 },
  { path: '/docs/analytics', priority: 0.5 },
  { path: '/docs/local-dev', priority: 0.5 },
];

/** Rebuilt every 5 minutes, so a learner who leaves the hub leaves the sitemap too. */
export const revalidate = 300;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = SITE_URL;

  let showcases: Awaited<ReturnType<typeof showcaseRepository.findSitemapEntries>> = [];
  let courses: Awaited<ReturnType<typeof courseRepository.findAll>> = [];
  try {
    [showcases, courses] = await Promise.all([showcaseRepository.findSitemapEntries(), courseRepository.findAll()]);
  } catch (err) {
    // DB unavailable at build time — return static routes only. Later, throwing keeps the last good sitemap.
    if (process.env.NEXT_PHASE !== 'phase-production-build') throw err;
  }

  return [
    { url: base, lastModified: new Date(), changeFrequency: 'weekly', priority: 1.0 },
    { url: `${base}/explore`, lastModified: new Date(), changeFrequency: 'daily', priority: 0.9 },
    { url: `${base}/acceptable-use`, changeFrequency: 'yearly', priority: 0.3 },
    ...DOCS_PAGES.map(({ path, priority }) => ({ url: `${base}${path}`, changeFrequency: 'monthly' as const, priority })),
    ...frameworkParams().map(({ slug }) => ({
      url: `${base}/docs/frameworks/${slug}`,
      changeFrequency: 'monthly' as const,
      priority: 0.6,
    })),
    ...showcases.map(({ project, updatedAt }) => ({
      url: `${base}/explore/${project.slug}`,
      lastModified: updatedAt,
      changeFrequency: 'weekly' as const,
      priority: 0.7,
    })),
    ...courses.map(({ slug, updatedAt }) => ({
      url: `${base}/explore/courses/${slug}`,
      lastModified: updatedAt,
      changeFrequency: 'weekly' as const,
      priority: 0.7,
    })),
    // Portfolios with at least one verified project.
    ...[...new Set(showcases.map((s) => s.project.user.handle).filter((h): h is string => !!h))].map((handle) => ({
      url: `${base}/u/${handle}`,
      changeFrequency: 'weekly' as const,
      priority: 0.6,
    })),
  ];
}
