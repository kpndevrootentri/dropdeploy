import type { Metadata } from 'next';
import { inviteService } from '@/services/invite';
import { isEmailConfigured } from '@/lib/email';
import { createLogger } from '@/lib/logger';
import { InviteForm } from './invite-form';

const log = createLogger('invite-page');

// The token is in the URL; never send it to another site in a Referer header.
export const metadata: Metadata = { title: 'Set password', referrer: 'no-referrer' };

export default async function InvitePage({
  params,
}: {
  params: Promise<{ token: string }>;
}): Promise<React.ReactElement> {
  const { token } = await params;
  // Checked on load, so a dead link says so before anyone types a password; submitting checks again,
  // so when the check itself fails the form shows and submit makes the final call.
  const live = await inviteService.isLive(token).catch((err) => {
    log.warn('Invite link check failed', { error: String(err) });
    return true;
  });
  // The forgot-password form can only send a new link while email is on.
  return <InviteForm token={token} live={live} canRequest={isEmailConfigured()} />;
}
