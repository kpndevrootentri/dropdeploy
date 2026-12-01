import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { ABUSE_DETAILS_MAX, ABUSE_DETAILS_MIN, ABUSE_REASONS, ABUSE_URL_MAX, type AbuseReason } from '@/lib/abuse-report';
import { handleApiError } from '@/lib/api-error';
import { AppError, ValidationError } from '@/lib/errors';
import { createLogger } from '@/lib/logger';
import { checkAbuseReportRateLimit, getClientIp, holdAbuseReportDailyLimit } from '@/lib/rate-limit';
import { abuseReportService } from '@/services/abuse-report';

const log = createLogger('abuse-reports');

/** Largest request body accepted, in bytes: a URL, a reason and the details, with room for JSON escapes. */
const MAX_BODY_BYTES = 16 * 1024;

const reportSchema = z.object({
  // Re-serialised by URL, so the email subject never carries the raw input (control characters included).
  url: z
    .url({ protocol: /^https?$/, error: 'Enter the full URL of the site, starting with https://' })
    .max(ABUSE_URL_MAX, 'That URL is too long')
    .transform((url) => new URL(url).href),
  // z.enum needs a tuple; the keys of ABUSE_REASONS are exactly AbuseReason.
  reason: z.enum(Object.keys(ABUSE_REASONS) as [AbuseReason, ...AbuseReason[]], 'Pick a reason'),
  details: z
    .string()
    .trim()
    .min(ABUSE_DETAILS_MIN, `Describe what you saw in at least ${ABUSE_DETAILS_MIN} characters`)
    .max(ABUSE_DETAILS_MAX, `Keep the details under ${ABUSE_DETAILS_MAX} characters`),
  /** Hidden from people by the form; a bot that fills in every field fills in this one too. */
  website: z.string().max(200).optional(),
});

/**
 * POST /api/abuse-reports
 * Public: anyone can report a site, or an owner appeal a stop, from /acceptable-use. The report is
 * emailed to the admins; nothing is stored and nobody is replied to.
 */
export async function POST(req: NextRequest): Promise<NextResponse<unknown>> {
  const limited = checkAbuseReportRateLimit(getClientIp(req));
  if (limited) return limited;

  try {
    const raw = await req.text();
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) throw new ValidationError('That report is too long');
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new ValidationError('Invalid request');
    }
    const parsed = reportSchema.safeParse(body);
    if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? 'Invalid report');

    const { website, ...report } = parsed.data;
    // A filled-in trap field answers like a sent report, so the bot learns nothing, but emails no one.
    if (website) return NextResponse.json({ success: true });

    const daily = holdAbuseReportDailyLimit();
    if (daily.refused) {
      // Otherwise nobody would know the form is refusing reports.
      log.warn('Daily abuse report limit reached; report not sent', { url: report.url, reason: report.reason });
      return daily.refused;
    }
    let sent = false;
    try {
      sent = await abuseReportService.report(report);
    } finally {
      if (!sent) daily.refund(1);
    }
    if (!sent) throw new AppError('REPORT_NOT_SENT', "Your report couldn't be sent right now. Please try again later.", 503);
    return NextResponse.json({ success: true });
  } catch (error) {
    return handleApiError(error);
  }
}
