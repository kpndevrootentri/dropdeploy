// Kept apart from the showcase service so client components can import the tags and limit without it.
export const SHOWCASE_TAGS = ['api', 'dashboard', 'bot', 'data', 'utility', 'web', 'ml', 'cli', 'website', 'seo', 'social', 'ads', 'content', 'wordpress', 'copywriting', 'leadforms', 'mobile', 'other'] as const;
export type ShowcaseTag = (typeof SHOWCASE_TAGS)[number];

/** How each tag reads on Explore and in the publish form. */
export const TAG_LABELS: Record<ShowcaseTag, string> = {
  api: 'API',
  dashboard: 'Dashboard',
  bot: 'Bot',
  data: 'Data Tool',
  utility: 'Utility',
  web: 'Web App',
  ml: 'ML / AI',
  cli: 'CLI',
  website: 'Website',
  seo: 'SEO',
  social: 'Social media',
  ads: 'Ads',
  content: 'Content',
  wordpress: 'WordPress',
  copywriting: 'Copywriting',
  leadforms: 'Lead forms',
  mobile: 'Mobile-friendly design',
  other: 'Other',
};

/** Longest "How you built it" text, after trimming. */
export const HOW_BUILT_MAX = 1500;
