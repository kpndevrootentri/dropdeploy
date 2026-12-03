'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { InvalidLinkError } from '@/lib/errors';

export function InviteForm({
  token,
  live,
  canRequest,
}: {
  token: string;
  live: boolean;
  canRequest: boolean;
}): React.ReactElement {
  const [invalid, setInvalid] = useState(!live);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    if (password !== confirm) {
      setError('Passwords do not match');
      return;
    }
    setLoading(true);
    try {
      const res = await fetch('/api/auth/invite/accept', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      });
      const body = await res.json().catch(() => ({}));
      if (body?.error?.code === InvalidLinkError.CODE) {
        setInvalid(true);
        return;
      }
      if (!res.ok) {
        setError(body?.error?.message ?? 'Could not set your password');
        return;
      }
      setDone(true);
    } catch {
      setError('Something went wrong');
    } finally {
      setLoading(false);
    }
  };

  if (invalid) {
    return (
      <main className="min-h-screen flex flex-col items-center justify-center p-8">
        <Card className="w-full max-w-sm">
          <CardHeader>
            <CardTitle className="text-center">Can&apos;t use this link</CardTitle>
            <CardDescription className="text-center" role="alert">
              This link is invalid, has expired or was already used.{' '}
              {canRequest ? 'Request a new one' : 'Ask whoever sent it to you for a new one'}, or sign in if you
              already set your password.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {canRequest && (
              <Button asChild className="w-full">
                <Link href="/forgot-password">Request a new link</Link>
              </Button>
            )}
            <p className="text-center text-sm text-muted-foreground">
              <Link href="/login" className="underline underline-offset-4 hover:text-foreground">
                Back to sign in
              </Link>
            </p>
          </CardContent>
        </Card>
      </main>
    );
  }

  return (
    <main className="min-h-screen flex flex-col items-center justify-center p-8">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="text-center">{done ? 'Password set' : 'Set your password'}</CardTitle>
          <CardDescription className="text-center">
            {done ? 'You can sign in now.' : 'Choose a password for your Entrify account'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {done ? (
            <Button asChild className="w-full">
              <Link href="/login">Sign in</Link>
            </Button>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="invite-password">Password</Label>
                <Input
                  id="invite-password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={8}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="invite-confirm">Confirm password</Label>
                <Input
                  id="invite-confirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  required
                  minLength={8}
                />
              </div>
              {error && (
                <p className="text-sm text-destructive" role="alert">
                  {error}
                </p>
              )}
              <Button type="submit" className="w-full" disabled={loading}>
                {loading ? 'Saving…' : 'Set password'}
              </Button>
              <p className="text-center text-xs text-muted-foreground">
                By setting a password you agree to the{' '}
                <Link href="/acceptable-use" target="_blank" className="underline underline-offset-4">
                  Acceptable Use Policy
                </Link>
              </p>
            </form>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
