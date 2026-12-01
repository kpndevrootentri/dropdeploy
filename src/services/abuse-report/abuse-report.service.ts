import { userRepository, type IUserRepository } from '@/repositories/user.repository';
import { emailService, sendToEach, type EmailService } from '@/services/email';
import { ABUSE_REASONS, type AbuseReason } from '@/lib/abuse-report';
import { appUrl } from '@/lib/email';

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
    const projects = appUrl('/dashboard/admin/projects');
    const subject = `${reason === 'appeal' ? 'Appeal' : 'Abuse report'}: ${url}`;
    const text =
      `Someone sent this from the Acceptable Use Policy page.\n\n` +
      `Site: ${url}\nReason: ${ABUSE_REASONS[reason]}\n\n${details}\n\n` +
      `The form takes no contact details, so there is no one to reply to. ` +
      `Stop the site or suspend its owner in Admin → Projects, or restart it if an appeal is right:\n${projects}\n`;
    return sendToEach(this.email, admins, { kind: 'abuse', subject, text });
  }
}

export const abuseReportService = new AbuseReportService();
