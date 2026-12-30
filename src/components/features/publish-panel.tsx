'use client';

import { useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input, CODE_FIELD_PROPS } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { useCopyFeedback } from '@/components/ui/copy-value';
import { apiRequest, failureMessage } from '@/lib/api-request';
import { cn, formatDate } from '@/lib/utils';
import { Check, Copy, ExternalLink, Globe, Loader2, Rocket } from 'lucide-react';
import { HOW_BUILT_MAX, SHOWCASE_TAGS, TAG_LABELS, type ShowcaseTag } from '@/lib/showcase-tags';
import type { HubReviewStatus } from '@/lib/hub-checks';

interface ProjectShowcase {
  id: string;
  shortDescription: string;
  tags: string[];
  liveUrl: string | null;
  repoUrl: string | null;
  contactUrl: string | null;
  howBuilt: string | null;
  isPublished: boolean;
  publishedAt: string | null;
  viewCount: number;
  reviewStatus: HubReviewStatus;
  reviewNote: string | null;
  verifiedAt: string | null;
  updatedAt: string;
}

/** GET /api/projects/[id]/showcase/submit */
interface HubStatus {
  canSubmit: boolean;
  reason: string | null;
  listed: boolean;
  listedReason: string | null;
}

interface PublishPanelProps {
  projectId: string;
  projectName: string;
  projectSlug: string;
  defaultLiveUrl?: string;
  defaultRepoUrl?: string;
  /** The project is in a batch, so it can be sent for mentor review. */
  inBatch?: boolean;
}

/** A mentor is checking, or has checked, the saved links, so the form must not fill in a different one. */
const linksInReview = (s: ProjectShowcase | null): boolean => s?.reviewStatus === 'SUBMITTED' || s?.reviewStatus === 'VERIFIED';

export function PublishPanel({
  projectId,
  projectSlug,
  defaultLiveUrl = '',
  defaultRepoUrl = '',
  inBatch = false,
}: PublishPanelProps): React.ReactElement {
  const [showcase, setShowcase] = useState<ProjectShowcase | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [hubStatus, setHubStatus] = useState<HubStatus | null>(null);

  const [shortDescription, setShortDescription] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  // Starts at the default, so the sync below also covers a deploy landing while the form loads.
  const [liveUrl, setLiveUrl] = useState(defaultLiveUrl);
  // A first deploy landing later moves the Live URL along, unless the user has typed their own.
  const [seenLiveDefault, setSeenLiveDefault] = useState(defaultLiveUrl);
  if (defaultLiveUrl !== seenLiveDefault) {
    setSeenLiveDefault(defaultLiveUrl);
    if (liveUrl === seenLiveDefault && !linksInReview(showcase)) setLiveUrl(defaultLiveUrl);
  }
  const [repoUrl, setRepoUrl] = useState(defaultRepoUrl);
  const [contactUrl, setContactUrl] = useState('');
  const [howBuilt, setHowBuilt] = useState('');
  const [isPublished, setIsPublished] = useState(false);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [lastSaved, setLastSaved] = useState<'published' | 'updated' | 'draft' | 'unpublished' | null>(null);

  const exploreUrl = `/explore/${projectSlug}`;
  const shareUrl = `${typeof window !== 'undefined' ? window.location.origin : ''}${exploreUrl}`;
  const { copied, copy: handleCopyLink } = useCopyFeedback(shareUrl);

  useEffect(() => {
    apiRequest<ProjectShowcase | null>(`/api/projects/${projectId}/showcase`)
      .then((s) => {
        if (!s) return;
        setShowcase(s);
        setShortDescription(s.shortDescription);
        setTags(s.tags);
        setLiveUrl((cur) => s.liveUrl ?? (linksInReview(s) ? '' : cur));
        setRepoUrl(s.repoUrl ?? '');
        setContactUrl(s.contactUrl ?? '');
        setHowBuilt(s.howBuilt ?? '');
        setIsPublished(s.isPublished);
      })
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  }, [projectId]);

  // Asked again after every save, so the banner and the Submit button follow the server's rules.
  const savedAt = showcase?.updatedAt;
  const reviewStatus = showcase?.reviewStatus;
  useEffect(() => {
    let stale = false;
    apiRequest<HubStatus>(`/api/projects/${projectId}/showcase/submit`)
      .then((s) => { if (!stale) setHubStatus(s); })
      .catch(() => { if (!stale) setHubStatus(null); });
    return () => { stale = true; };
  }, [projectId, savedAt, reviewStatus]);

  const toggleTag = (tag: string): void => {
    setTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : prev.length < 3 ? [...prev, tag] : prev
    );
  };

  const howBuiltLength = howBuilt.trim().length;
  const howBuiltTooLong = howBuiltLength > HOW_BUILT_MAX;
  const hasBasics = shortDescription.trim().length > 0 && tags.length > 0;
  const canPublish = hasBasics && !howBuiltTooLong;
  // Submit sends the saved listing, so a link that is only in the form would be missing from what the mentor verifies.
  const linksUnsaved = !!showcase && (liveUrl.trim() !== (showcase.liveUrl ?? '') || repoUrl.trim() !== (showcase.repoUrl ?? '') || contactUrl.trim() !== (showcase.contactUrl ?? ''));

  const handleSave = async (publish: boolean): Promise<void> => {
    setSaveError(null);
    setLastSaved(null);
    setSaving(true);
    try {
      const saved = await apiRequest<ProjectShowcase | undefined>(`/api/projects/${projectId}/showcase`, {
        method: 'PUT',
        body: {
          shortDescription: shortDescription.trim(),
          tags,
          liveUrl: liveUrl.trim() || null,
          repoUrl: repoUrl.trim() || null,
          contactUrl: contactUrl.trim() || null,
          // Only Unpublish gets here with a story that is too long; leaving it out keeps the saved one.
          howBuilt: howBuiltTooLong ? undefined : howBuilt.trim() || null,
          isPublished: publish,
        },
        fallback: 'Failed to save',
      });
      setShowcase(saved ?? null);
      setIsPublished(publish);
      const outcome = publish ? (isPublished ? 'updated' : 'published') : isPublished ? 'unpublished' : 'draft';
      setLastSaved(outcome);
      setTimeout(() => setLastSaved(null), 2500);
    } catch (err) {
      setSaveError(failureMessage(err));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  // An empty form here would read as no listing yet, and saving it would replace the real one.
  if (loadFailed) {
    return (
      <p className="py-20 text-center text-sm text-destructive" role="alert">
        Could not load the listing. Reload the page to try again.
      </p>
    );
  }

  return (
    <div className="space-y-6">
      {/* Published status banner: "Listed" only when the server says the hub shows it. */}
      {isPublished && (
        hubStatus?.listed ? (
          <div className="flex items-center gap-3 rounded-lg border border-green-500/30 bg-green-50/50 dark:bg-green-950/20 px-4 py-3">
            <div className="h-2 w-2 rounded-full bg-green-500 animate-pulse shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-green-700 dark:text-green-400">Listed on Explore</p>
              <p className="text-xs text-muted-foreground truncate">{shareUrl}</p>
            </div>
            <div className="flex shrink-0 gap-4">
              <Button variant="ghost" size="icon-xs" onClick={handleCopyLink} title="Copy link" aria-label="Copy link">
                {copied ? <Check className="h-3.5 w-3.5 text-green-600" /> : <Copy className="h-3.5 w-3.5" />}
              </Button>
              <Button variant="ghost" size="icon-xs" asChild>
                <a href={exploreUrl} target="_blank" rel="noopener noreferrer" title="View public page" aria-label="View public page">
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </Button>
            </div>
          </div>
        ) : hubStatus && (
          <div className="rounded-lg border px-4 py-3">
            <p className="text-sm font-medium">Published, not on Explore yet</p>
            <p className="text-xs text-muted-foreground">{hubStatus.listedReason}</p>
          </div>
        )
      )}

      {/* View count */}
      {showcase && showcase.viewCount > 0 && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Globe className="h-4 w-4" />
          <span>{showcase.viewCount.toLocaleString()} view{showcase.viewCount !== 1 ? 's' : ''}</span>
        </div>
      )}

      {inBatch && <MentorReviewCard projectId={projectId} showcase={showcase} hubStatus={hubStatus} linksUnsaved={linksUnsaved} onChange={setShowcase} />}

      {/* Publication form */}
      <Card>
        <CardHeader>
          <CardTitle as="h2" className="text-base">Showcase Details</CardTitle>
          <CardDescription>
            Tell others what your tool does. Once a mentor verifies it, this appears on the public Explore page while your public profile (Settings) is on.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {/* Short description */}
          <div className="space-y-2">
            <Label htmlFor="pub-desc">
              Short description <span className="text-destructive">*</span>
            </Label>
            <Textarea
              id="pub-desc"
              value={shortDescription}
              onChange={(e) => setShortDescription(e.target.value.slice(0, 140))}
              rows={2}
              placeholder="A one-liner that tells visitors what your tool does…"
              maxLength={140}
            />
            <p className={cn('text-xs', shortDescription.length >= 130 ? 'text-warning' : 'text-muted-foreground')}>
              {shortDescription.length}/140
            </p>
          </div>

          {/* How you built it: typing past the limit is allowed, so a long paste is never cut silently. */}
          <div className="space-y-2">
            <Label htmlFor="pub-how-built">
              How you built it <span className="text-muted-foreground font-normal">(optional)</span>
            </Label>
            <p id="pub-how-built-hint" className="text-xs text-muted-foreground">What problem did you solve, and what was hard?</p>
            <Textarea
              id="pub-how-built"
              value={howBuilt}
              onChange={(e) => setHowBuilt(e.target.value)}
              rows={6}
              aria-describedby="pub-how-built-hint pub-how-built-count"
              aria-invalid={howBuiltTooLong}
            />
            <p id="pub-how-built-count" className={cn('text-xs', howBuiltTooLong ? 'text-destructive' : 'text-muted-foreground')}>
              {howBuiltLength}/{HOW_BUILT_MAX}
            </p>
          </div>

          {/* Skills shown (stored as tags) */}
          <div className="space-y-2">
            <p id="pub-skills-label" className="text-sm font-medium leading-none">
              Skills shown <span className="text-destructive">*</span>{' '}
              <span className="text-muted-foreground font-normal">(pick up to 3)</span>
            </p>
            <div role="group" aria-labelledby="pub-skills-label" className="flex flex-wrap gap-2">
              {SHOWCASE_TAGS.map((tag) => {
                const selected = tags.includes(tag);
                const disabled = !selected && tags.length >= 3;
                return (
                  <button
                    key={tag}
                    type="button"
                    aria-pressed={selected}
                    disabled={disabled}
                    onClick={() => toggleTag(tag)}
                    className={cn(
                      'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                      selected
                        ? 'border-primary bg-primary text-primary-foreground'
                        : disabled
                          ? 'border-border bg-muted text-muted-foreground opacity-40 cursor-not-allowed'
                          : 'border-border bg-background hover:bg-muted text-foreground'
                    )}
                  >
                    {TAG_LABELS[tag]}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Links */}
          <div className="space-y-3">
            <Label>Links</Label>

            <div className="space-y-1.5">
              <Label htmlFor="pub-live-url" className="text-xs font-normal text-muted-foreground">Live URL</Label>
              <Input
                id="pub-live-url"
                {...CODE_FIELD_PROPS}
                value={liveUrl}
                onChange={(e) => setLiveUrl(e.target.value)}
                placeholder="https://your-tool.domain.in"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="pub-repo-url" className="text-xs font-normal text-muted-foreground">Repository URL</Label>
              <Input
                id="pub-repo-url"
                {...CODE_FIELD_PROPS}
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
                placeholder="https://github.com/you/repo"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="pub-contact-url" className="text-xs font-normal text-muted-foreground">Contact / Support URL (optional)</Label>
              <Input
                id="pub-contact-url"
                {...CODE_FIELD_PROPS}
                value={contactUrl}
                onChange={(e) => setContactUrl(e.target.value)}
                placeholder="https://your-contact-page.com"
              />
            </div>
          </div>

          {saveError && (
            <p className="text-sm text-destructive" role="alert">{saveError}</p>
          )}

          {/* Actions */}
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button
              onClick={() => { void handleSave(true); }}
              disabled={saving || !canPublish}
            >
              {saving ? (
                <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Saving…</>
              ) : lastSaved === 'published' || lastSaved === 'updated' ? (
                <><Check className="mr-2 h-4 w-4" />{lastSaved === 'updated' ? 'Updated' : 'Published'}</>
              ) : (
                <><Rocket className="mr-2 h-4 w-4" />{isPublished ? 'Update listing' : 'Publish to Explore'}</>
              )}
            </Button>

            <Button
              variant="outline"
              onClick={() => { void handleSave(false); }}
              disabled={saving || !(isPublished ? hasBasics : canPublish)}
            >
              {lastSaved === 'draft' ? (
                <><Check className="mr-2 h-4 w-4 text-green-600" />Draft saved</>
              ) : lastSaved === 'unpublished' ? (
                <><Check className="mr-2 h-4 w-4" />Unpublished</>
              ) : isPublished ? (
                'Unpublish'
              ) : (
                'Save draft'
              )}
            </Button>

            {/* Always mounted, so a screen reader announces the reason when it appears. */}
            <p role="status" className="text-xs text-muted-foreground">
              {canPublish
                ? null
                : shortDescription.trim().length === 0
                  ? 'Add a description to publish'
                  : tags.length === 0
                    ? 'Select at least one skill'
                    : `Shorten “How you built it” to ${HOW_BUILT_MAX} characters`}
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Preview card */}
      <Card>
        <CardHeader>
          <CardTitle as="h2" className="text-base">Preview</CardTitle>
          <CardDescription>How your listing looks on the Explore page.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="rounded-lg border bg-card p-4 space-y-3 max-w-sm">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-semibold text-sm truncate">{shortDescription || <span className="text-muted-foreground italic">Your short description…</span>}</p>
              </div>
              {isPublished && (
                <Badge variant="secondary" className="shrink-0 text-xs">Live</Badge>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {tags.length > 0
                ? tags.map((t) => (
                    <Badge key={t} variant="outline" className="text-xs font-normal">
                      {TAG_LABELS[t as ShowcaseTag] ?? t}
                    </Badge>
                  ))
                : <span className="text-xs text-muted-foreground">No skills yet</span>
              }
            </div>
            {liveUrl && (
              <p className="text-xs text-muted-foreground truncate">{liveUrl}</p>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

const REVIEW_COPY: Record<HubReviewStatus, { title: string; body: string; action: string | null }> = {
  DRAFT: { title: 'Ready when you are', body: 'Your mentor checks four points before it goes public.', action: 'Submit for review' },
  SUBMITTED: { title: 'Waiting for your mentor', body: 'You can still take it back and edit.', action: 'Withdraw' },
  CHANGES_REQUESTED: { title: 'Your mentor asked for a change', body: 'Update your project, then submit it again.', action: 'Submit again' },
  VERIFIED: { title: 'Your project is verified', body: 'It shows on the hub while it is published and your public profile is on.', action: null },
};

/** Draft → Submitted (or Changes requested) → Verified. Only the owner and the batch's mentors see this until it is verified. */
function MentorReviewCard({ projectId, showcase, hubStatus, linksUnsaved, onChange }: {
  projectId: string;
  showcase: ProjectShowcase | null;
  hubStatus: HubStatus | null;
  linksUnsaved: boolean;
  onChange: (s: ProjectShowcase) => void;
}): React.ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status: HubReviewStatus = showcase?.reviewStatus ?? 'DRAFT';
  const copy = REVIEW_COPY[status];
  /** The button submits (rather than withdraws). */
  const submitting = status === 'DRAFT' || status === 'CHANGES_REQUESTED';
  const at = status === 'DRAFT' ? 0 : status === 'VERIFIED' ? 2 : 1;
  const steps = ['1. Draft', status === 'CHANGES_REQUESTED' ? '2. Changes requested' : '2. Submitted to mentor', '3. Verified and public'];

  const act = async (): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      onChange(await apiRequest<ProjectShowcase>(`/api/projects/${projectId}/showcase/submit`, {
        method: status === 'SUBMITTED' ? 'DELETE' : 'POST',
        fallback: 'Something went wrong',
      }));
    } catch (err) {
      setError(failureMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="text-base">Mentor review</CardTitle>
        <CardDescription>Only you and your batch mentors can see this until the project is verified.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ol className="grid gap-2 sm:grid-cols-3">
          {steps.map((label, i) => (
            <li
              key={label}
              aria-current={i === at ? 'step' : undefined}
              className={cn(
                'rounded-md border px-3 py-2 text-xs font-medium',
                i === at ? 'border-primary bg-primary/10 text-foreground' : i < at ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              {label}
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium">{copy.title}</p>
            <p className="text-xs text-muted-foreground">
              {status === 'VERIFIED' && showcase?.verifiedAt ? `Verified on ${formatDate(showcase.verifiedAt)}. ` : ''}
              {submitting && hubStatus?.reason ? hubStatus.reason : status === 'DRAFT' && !showcase ? 'Save the showcase details below first.' : submitting && linksUnsaved ? 'Save your links below first, so your mentor checks the right ones.' : copy.body}
            </p>
          </div>
          {copy.action && (
            <Button size="sm" variant={status === 'SUBMITTED' ? 'outline' : 'default'} disabled={busy || !showcase || (submitting && (!hubStatus?.canSubmit || linksUnsaved))} onClick={() => { void act(); }}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {copy.action}
            </Button>
          )}
        </div>
        {showcase?.reviewNote && (status === 'CHANGES_REQUESTED' || status === 'VERIFIED') && (
          <blockquote className="rounded-md border-l-2 border-primary bg-muted/50 px-3 py-2 text-sm">
            <p className="whitespace-pre-wrap">{showcase.reviewNote}</p>
            <footer className="mt-1 text-xs text-muted-foreground">Your mentor</footer>
          </blockquote>
        )}
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      </CardContent>
    </Card>
  );
}
