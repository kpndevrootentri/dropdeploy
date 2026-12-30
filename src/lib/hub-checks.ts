/**
 * The four checks a mentor ticks before verifying a project for the hub. Written for the
 * Digital Marketing pilot (WordPress sites). Keys are stored in ProjectShowcase.reviewChecks.
 */
export const HUB_CHECKS = [
  { key: 'live', label: 'Live and public', hint: 'The site loads for anyone, with no sign-in.' },
  { key: 'mobile', label: 'Works on a phone', hint: 'Pages and buttons work on a small screen.' },
  { key: 'own-content', label: "The learner's own content", hint: 'Copy and photos are the learner’s own work.' },
  { key: 'seo', label: 'SEO basics in place', hint: 'Every page has a title, a description and clear headings.' },
] as const;

export type HubCheckKey = (typeof HUB_CHECKS)[number]['key'];

export const HUB_CHECK_KEYS = HUB_CHECKS.map((c) => c.key) as [HubCheckKey, ...HubCheckKey[]];

export const HUB_STATUS_LABELS = {
  DRAFT: 'Draft',
  SUBMITTED: 'Submitted',
  CHANGES_REQUESTED: 'Changes requested',
  VERIFIED: 'Verified',
} as const;

export type HubReviewStatus = keyof typeof HUB_STATUS_LABELS;

/** How the hub names a learner: their display name, else their handle. Never any part of the email. */
export function authorName(user: { name: string | null; handle: string | null }): string {
  return user.name || user.handle || 'An Entri learner';
}
