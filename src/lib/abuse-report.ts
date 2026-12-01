/**
 * The abuse report form on /acceptable-use. Dependency-free: the form and the API route both import it.
 * The key is what the form sends; the label is what the form shows and the admins' email says.
 */
export const ABUSE_REASONS = {
  phishing: 'Phishing or a fake login page',
  malware: 'Malware or harmful downloads',
  copyright: 'Copyright infringement or piracy',
  network: 'Spam or network abuse',
  other: 'Something else that breaks the policy',
  appeal: 'Appeal: my site was stopped or my account suspended',
} as const;

export type AbuseReason = keyof typeof ABUSE_REASONS;

export const ABUSE_URL_MAX = 500;
export const ABUSE_DETAILS_MIN = 10;
export const ABUSE_DETAILS_MAX = 2000;
