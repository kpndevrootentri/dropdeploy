'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ABUSE_DETAILS_MAX, ABUSE_DETAILS_MIN, ABUSE_REASONS, ABUSE_URL_MAX, type AbuseReason } from '@/lib/abuse-report';

/** Sends a report or an appeal to the admins through POST /api/abuse-reports. */
export function ReportForm(): React.ReactElement {
  const [url, setUrl] = useState('');
  const [reason, setReason] = useState<AbuseReason>('phishing');
  const [details, setDetails] = useState('');
  const [website, setWebsite] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch('/api/abuse-reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, reason, details, website }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body?.error?.message ?? 'Could not send the report');
        return;
      }
      setSent(true);
    } catch {
      setError('Something went wrong');
    } finally {
      setLoading(false);
    }
  };

  if (sent) {
    return (
      // Focused when it appears: the button that had focus is gone, and this gets it read out.
      <p role="status" tabIndex={-1} ref={(el) => el?.focus()} className="rounded-lg border border-border p-4 text-foreground">
        Thanks. Your report went to the Entrify admins, who will check the site and act on it. You won&apos;t get a
        reply.
      </p>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="relative space-y-4 rounded-lg border border-border p-4">
      <div className="space-y-2">
        <Label htmlFor="report-url">Site URL</Label>
        <Input
          id="report-url"
          type="url"
          required
          maxLength={ABUSE_URL_MAX}
          placeholder="https://example.entrify.site/page"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="report-reason">Reason</Label>
        <select
          id="report-reason"
          className="h-9 w-full rounded-md border bg-background px-2 text-base md:text-sm text-foreground"
          value={reason}
          // The options are the keys of ABUSE_REASONS, so the value is always an AbuseReason.
          onChange={(e) => setReason(e.target.value as AbuseReason)}
        >
          {Object.entries(ABUSE_REASONS).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-2">
        <Label htmlFor="report-details">What did you see?</Label>
        <Textarea
          id="report-details"
          required
          minLength={ABUSE_DETAILS_MIN}
          maxLength={ABUSE_DETAILS_MAX}
          rows={4}
          placeholder={reason === 'appeal' ? 'Which site or account it is, and why the decision is wrong' : 'For example, a page asking for passwords'}
          value={details}
          onChange={(e) => setDetails(e.target.value)}
        />
      </div>
      {/* A trap for bots: off-screen and hidden from screen readers, so only a bot fills it in. */}
      <div aria-hidden="true" className="absolute -left-[10000px] top-0 h-px w-px overflow-hidden">
        <label htmlFor="report-website">Website</label>
        <input
          id="report-website"
          tabIndex={-1}
          autoComplete="off"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
        />
      </div>
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      <Button type="submit" disabled={loading}>
        {loading ? 'Sending…' : 'Send report'}
      </Button>
    </form>
  );
}
