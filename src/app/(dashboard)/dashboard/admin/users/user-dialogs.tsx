'use client';

// Each dialog keeps its own form state, so typing in one re-renders only that dialog, not the user table.
// The page gives each a new key on every open, so the form starts empty while the close animation still plays.

import { useMemo, useState } from 'react';
import { Eye, EyeOff, Mail } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, CODE_FIELD_PROPS } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { CopyValue } from '@/components/ui/copy-value';
import { adminRequest } from '@/components/admin/admin-request';
import { extractEmails } from '@/lib/utils';
import type { PasswordLinkKind } from '@/services/invite';

interface BulkResult {
  created: { email: string; invitePath: string }[];
  skipped: string[];
  invalid: string[];
  emailing: boolean;
}

/** A password or invite link an admin just issued. */
interface PasswordLink {
  url: string;
  emailed: boolean;
}

/** An invite link issued from a row, shown once in the create dialog. */
export interface IssuedInvite extends PasswordLink {
  email: string;
}

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Issues a one-time password link and emails it; the link also comes back, once. */
export function issuePasswordLink(userId: string, kind: PasswordLinkKind): Promise<{ invitePath: string; emailed: boolean }> {
  const fallback = kind === 'reset' ? 'Failed to create a reset link' : 'Failed to create an invite link';
  return adminRequest(`/api/admin/users/${userId}/invite`, { method: 'POST', body: { kind }, fallback });
}

/** Invite links are returned as paths; the admin shares the full URL. */
export function inviteUrl(path: string): string {
  return `${window.location.origin}${path}`;
}

/** fetch rejects with a TypeError when no answer came back; adminRequest's own errors carry the API's message. */
export function failureMessage(err: unknown): string {
  return err instanceof Error && !(err instanceof TypeError) ? err.message : 'Network error';
}

export function CreateUserDialog({
  open,
  onOpenChange,
  issued,
  onCreated,
}: DialogProps & { issued?: IssuedInvite; onCreated: () => void }): React.ReactElement {
  const [email, setEmail] = useState(issued?.email ?? '');
  const [error, setError] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [link, setLink] = useState<PasswordLink | null>(issued ?? null);

  const handleInvite = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    setInviting(true);
    try {
      const data = await adminRequest<{ invitePath: string; emailed?: boolean }>('/api/admin/users', {
        method: 'POST',
        body: { email },
        fallback: 'Failed to create user',
      });
      setLink({ url: inviteUrl(data.invitePath), emailed: !!data.emailed });
      onCreated();
    } catch (err) {
      setError(failureMessage(err));
    } finally {
      setInviting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{link ? 'Invite link' : 'Create User'}</DialogTitle>
        </DialogHeader>
        {link ? (
          <div className="space-y-2">
            <CopyValue label={`Invite link for ${email}`} value={link.url} emphasis />
            <p className="text-xs text-muted-foreground">
              {link.emailed
                ? `Emailed to ${email}. `
                : 'Not emailed (email is off or the send failed), so send it to them yourself. '}
              Shown once, valid for 7 days, works once, and replaces any earlier link. They choose their own password.
            </p>
          </div>
        ) : (
          <form id="invite-form" onSubmit={handleInvite} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="invite-email">Email</Label>
              <Input
                id="invite-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                placeholder="user@example.com"
                autoComplete="off"
              />
              <p className="text-xs text-muted-foreground">
                We email them a one-time invite link, and you get a copy. They can&apos;t sign in until they open it and choose a password.
              </p>
            </div>
            {error && (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            )}
          </form>
        )}
        <DialogFooter>
          {link ? (
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          ) : (
            <>
              <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={inviting}>
                Cancel
              </Button>
              <Button type="submit" form="invite-form" disabled={inviting}>
                {inviting ? 'Creating…' : 'Create User'}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ImportUsersDialog({ open, onOpenChange, onImported }: DialogProps & { onImported: () => void }): React.ReactElement {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<BulkResult | null>(null);
  // Up to 500 pasted lines: scan them only when the text changes.
  const emails = useMemo(() => extractEmails(text), [text]);

  const handleImport = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (emails.length === 0) {
      setError('No email addresses found');
      return;
    }
    setError(null);
    setImporting(true);
    try {
      setResult(await adminRequest<BulkResult>('/api/admin/users/bulk', { method: 'POST', body: { emails }, fallback: 'Failed to import users' }));
      onImported();
    } catch (err) {
      setError(failureMessage(err));
    } finally {
      setImporting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Import Users</DialogTitle>
        </DialogHeader>
        {result ? (
          <div className="space-y-3 text-sm">
            <p>
              <span className="font-semibold">{result.created.length}</span> created ·{' '}
              <span className="font-semibold">{result.skipped.length}</span> already existed ·{' '}
              <span className="font-semibold">{result.invalid.length}</span> invalid
            </p>
            {result.created.length > 0 && (
              <div className="space-y-1">
                <p className="text-muted-foreground">
                  {result.emailing
                    ? "Invite emails are on their way, as far as today's email quota allows; Admin → Email lists any held back. These links are a backup: shown once, valid for 7 days."
                    : 'Not emailed (email is off). Send each person their own link: shown once, valid for 7 days.'}
                </p>
                <CopyValue
                  label="All links (email, link per line)"
                  value={result.created.map((c) => `${c.email},${inviteUrl(c.invitePath)}`).join('\n')}
                />
                <ul className="max-h-48 overflow-y-auto space-y-2 pt-1">
                  {result.created.map((c) => (
                    <li key={c.email}>
                      <CopyValue label={c.email} value={inviteUrl(c.invitePath)} />
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {([['Already existed, not changed', result.skipped], ['Invalid', result.invalid]] as const).map(
              ([label, list]) =>
                list.length > 0 && (
                  <div key={label} className="space-y-1">
                    <p className="text-muted-foreground">{label}</p>
                    <p className="max-h-32 overflow-y-auto rounded-md bg-muted p-2 font-mono text-xs break-all">
                      {list.join(', ')}
                    </p>
                  </div>
                ),
            )}
          </div>
        ) : (
          <form id="import-form" onSubmit={handleImport} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="import-emails">Emails</Label>
              <Textarea
                id="import-emails"
                {...CODE_FIELD_PROPS}
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={8}
                placeholder={'one@entri.me\ntwo@entri.me'}
                className="font-mono md:text-xs"
              />
              <div className="flex items-center justify-between gap-2">
                <Input
                  type="file"
                  accept=".csv,.txt,text/csv,text/plain"
                  aria-label="Load emails from a CSV or text file"
                  className="max-w-[60%] md:text-xs"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (file) setText(await file.text());
                  }}
                />
                <p className="text-xs text-muted-foreground tabular-nums">
                  {emails.length} email{emails.length === 1 ? '' : 's'} found
                </p>
              </div>
              <p className="text-xs text-muted-foreground">
                Paste emails or load a CSV. Any email address in the text is picked up; headers and names are ignored. Up to 500 at a time.
                Each new user gets their own one-time invite link to choose a password. Existing accounts are skipped, never changed.
              </p>
            </div>
            {error && (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            )}
          </form>
        )}
        <DialogFooter>
          {result ? (
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          ) : (
            <>
              <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={importing}>
                Cancel
              </Button>
              <Button type="submit" form="import-form" disabled={importing || emails.length === 0}>
                {importing ? 'Importing…' : `Import ${emails.length || ''} Users`}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ResetPasswordDialog({
  open,
  onOpenChange,
  user,
  onReset,
}: DialogProps & { user?: { id: string; email: string }; onReset: () => void }): React.ReactElement {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [generatedPassword, setGeneratedPassword] = useState<string | null>(null);
  const [link, setLink] = useState<PasswordLink | null>(null);

  /** Emails the user a one-time link to choose their own password, and shows it as a fallback. */
  const handleSendResetLink = async (): Promise<void> => {
    if (!user) return;
    setError(null);
    setResetting(true);
    try {
      const { invitePath, emailed } = await issuePasswordLink(user.id, 'reset');
      setLink({ url: inviteUrl(invitePath), emailed });
    } catch (err) {
      setError(failureMessage(err));
    } finally {
      setResetting(false);
    }
  };

  /** Lets the server pick the password, then shows it once so the admin can copy it. */
  const handleGeneratePassword = async (): Promise<void> => {
    if (!user) return;
    setError(null);
    setResetting(true);
    try {
      const data = await adminRequest<{ generatedPassword: string }>(`/api/admin/users/${user.id}/reset-password`, {
        method: 'PATCH',
        body: { generate: true },
        fallback: 'Failed to reset password',
      });
      setGeneratedPassword(data.generatedPassword);
      onReset();
    } catch (err) {
      setError(failureMessage(err));
    } finally {
      setResetting(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!user) return;
    setError(null);
    setResetting(true);
    try {
      await adminRequest(`/api/admin/users/${user.id}/reset-password`, {
        method: 'PATCH',
        body: { newPassword: password },
        fallback: 'Failed to reset password',
      });
      onOpenChange(false);
      onReset();
    } catch (err) {
      setError(failureMessage(err));
    } finally {
      setResetting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Reset Password</DialogTitle>
        </DialogHeader>
        <div className="px-1 py-2 space-y-5">
          <p className="text-sm text-muted-foreground border-b border-border pb-4">
            Setting a new password for{' '}
            <span className="font-semibold text-foreground">{user?.email}</span>
          </p>
          {generatedPassword ? (
            <div className="space-y-2">
              <CopyValue label="New password" value={generatedPassword} emphasis />
              <p className="text-xs text-muted-foreground">
                Shown once — copy it now. They must choose their own password when they next sign in, and every
                session they had is signed out.
              </p>
            </div>
          ) : link ? (
            <div className="space-y-2">
              <CopyValue label="Password link" value={link.url} emphasis />
              <p className="text-xs text-muted-foreground">
                {link.emailed
                  ? `Emailed to ${user?.email}. `
                  : 'Not emailed (email is off or the send failed), so send it to them yourself. '}
                Works once and expires in 1 hour. Any password they have keeps working until they use it.
              </p>
            </div>
          ) : (
          <>
          <div className="space-y-2">
            <Button className="w-full" onClick={() => void handleSendResetLink()} disabled={resetting}>
              <Mail className="w-4 h-4" />
              Email them a reset link
            </Button>
            <p className="text-xs text-muted-foreground text-center">
              They choose their own password. Or set one for them below.
            </p>
          </div>
          <form id="reset-password-form" onSubmit={handleResetPassword} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="reset-password">New password</Label>
              <div className="relative">
                <Input
                  id="reset-password"
                  {...CODE_FIELD_PROPS}
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={8}
                  placeholder="Min 8 characters"
                  autoComplete="new-password"
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute inset-y-0 right-0 flex items-center rounded-md px-3 text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label="Show password"
                  aria-pressed={showPassword}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            {error && (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            )}
          </form>
          </>
          )}
        </div>
        <DialogFooter className="pt-2 border-t border-border">
          {generatedPassword || link ? (
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          ) : (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)} disabled={resetting}>
                Cancel
              </Button>
              <Button variant="outline" onClick={() => void handleGeneratePassword()} disabled={resetting}>
                Generate password
              </Button>
              <Button type="submit" form="reset-password-form" disabled={resetting}>
                {resetting ? 'Saving…' : 'Reset Password'}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function QuotaDialog({
  open,
  onOpenChange,
  user,
  onSaved,
}: DialogProps & {
  user?: { id: string; email: string; projectQuota: number; domainQuota: number };
  onSaved: () => void;
}): React.ReactElement {
  const [projects, setProjects] = useState(user ? String(user.projectQuota) : '');
  const [domains, setDomains] = useState(user ? String(user.domainQuota) : '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!user) return;
    const parsed = parseInt(projects, 10);
    const parsedDomains = parseInt(domains, 10);
    if (isNaN(parsed) || parsed < 0) {
      setError('Max projects must be a whole number, 0 or more');
      return;
    }
    if (isNaN(parsedDomains) || parsedDomains < 0) {
      setError('Max custom domains must be a whole number, 0 or more');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await adminRequest(`/api/admin/users/${user.id}/quota`, {
        method: 'PATCH',
        body: { projectQuota: parsed, domainQuota: parsedDomains },
        fallback: 'Failed to update quota',
      });
      onOpenChange(false);
      onSaved();
    } catch (err) {
      setError(failureMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Set quotas</DialogTitle>
        </DialogHeader>
        <div className="px-1 py-2 space-y-5">
          <p className="text-sm text-muted-foreground border-b border-border pb-4">
            Updating quotas for{' '}
            <span className="font-semibold text-foreground">{user?.email}</span>
          </p>
          <form id="quota-form" onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="quota-value">Max projects</Label>
              <Input
                id="quota-value"
                type="number"
                min={0}
                step={1}
                value={projects}
                onChange={(e) => setProjects(e.target.value)}
                required
                placeholder="5"
              />
              <p className="text-xs text-muted-foreground">
                Default is 5. Set to 0 to block project creation.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="domain-quota-value">Max custom domains</Label>
              <Input
                id="domain-quota-value"
                type="number"
                min={0}
                step={1}
                value={domains}
                onChange={(e) => setDomains(e.target.value)}
                required
                placeholder="2"
              />
              <p className="text-xs text-muted-foreground">
                Counts across all of this user&apos;s projects. Serving a site at both
                <code className="mx-1 font-mono">example.com</code> and
                <code className="mx-1 font-mono">www.example.com</code> uses two, so 1 blocks the
                commonest setup. Set to 0 to disable custom domains for this user.
              </p>
            </div>
            {error && (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            )}
          </form>
        </div>
        <DialogFooter className="pt-2 border-t border-border">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form="quota-form" disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
