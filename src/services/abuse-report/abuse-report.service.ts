import { userRepository, type IUserRepository } from '@/repositories/user.repository';
import { emailService, type EmailService } from '@/services/email';
import { ABUSE_REASONS, type AbuseReason } from '@/lib/abuse-report';
import { SES_SEND_GAP_MS } from '@/lib/email';
import { getConfig } from '@/lib/config';
import { sleep } from '@/lib/utils';

export interface AbuseReport {
  url: string;
  reason: AbuseReason;
  details: string;
}

/**
 * Emails reports from the Acceptable Use Policy page to the admins, who act on them.
 * The form takes no contact details, so nobody is replied to.
 */
export class AbuseReportService {
  constructor(
    private readonly users: Pick<IUserRepository, 'findActiveAdminEmails'> = userRepository,
    private readonly email: Pick<EmailService, 'send'> = emailService,
  ) {}

  /** Emails the report to every admin who is not suspended. True when at least one email went out. */
  async report({ url, reason, details }: AbuseReport): Promise<boolean> {
    const admins = await this.users.findActiveAdminEmails();
    const projects = `${getConfig().NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '') ?? ''}/dashboard/admin/projects`;
    const subject = `${reason === 'appeal' ? 'Appeal' : 'Abuse report'}: ${url}`;
    const text =
      `Someone sent this from the Acceptable Use Policy page.\n\n` +
      `Site: ${url}\nReason: ${ABUSE_REASONS[reason]}\n\n${details}\n\n` +
      `The form takes no contact details, so there is no one to reply to. ` +
      `Stop the site or suspend its owner in Admin → Projects, or restart it if an appeal is right:\n${projects}\n`;
    let hasSent = false;
    for (const [i, to] of admins.entries()) {
      if (i > 0) await sleep(SES_SEND_GAP_MS);
      if (await this.email.send({ to, kind: 'abuse', subject, text })) hasSent = true;
    }
    return hasSent;
  }
}

export const abuseReportService = new AbuseReportService();
