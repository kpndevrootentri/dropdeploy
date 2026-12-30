'use client';

import { use, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { BadgeCheck, ExternalLink, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { getProjectUrl } from '@/components/ui/framework-logo';
import { apiRequest, failureMessage } from '@/lib/api-request';
import { formatDate, cn } from '@/lib/utils';
import { HUB_CHECKS, HUB_STATUS_LABELS, type HubCheckKey, type HubReviewStatus } from '@/lib/hub-checks';
import { TAG_LABELS, type ShowcaseTag } from '@/lib/showcase-tags';
import { TITLE_SUFFIX } from '@/lib/json-ld';

interface Showcase {
  shortDescription: string;
  tags: string[];
  liveUrl: string | null;
  howBuilt: string | null;
  reviewStatus: HubReviewStatus;
  submittedAt: string | null;
  verifiedAt: string | null;
  reviewNote: string | null;
  reviewChecks: string[];
}

/** GET /api/cohorts/[cohortId]/projects/[projectId]/review */
interface ReviewView {
  project: {
    id: string; name: string; slug: string; type: string; stoppedAt: string | null;
    user: { name: string | null; email: string };
    liveDeployment: { containerPort: number | null } | null;
  };
  showcase: Showcase | null;
  queue: { id: string; name: string; student: string; submittedAt: string | null }[];
  canReview: boolean;
}

/** A mentor reviews one batch project for the hub: four checks, a note, then verify or request changes. */
export default function ReviewPage({ params }: { params: Promise<{ cohortId: string; projectId: string }> }): React.ReactElement {
  const { cohortId, projectId } = use(params);
  // Keyed by project, so picking another one from the queue starts with fresh checks, note and errors.
  return <Review key={projectId} cohortId={cohortId} projectId={projectId} />;
}

function Review({ cohortId, projectId }: { cohortId: string; projectId: string }): React.ReactElement {
  const [view, setView] = useState<ReviewView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checks, setChecks] = useState<HubCheckKey[]>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  /** Numbers each load, so a reply that comes back after a later one is dropped. */
  const requestRef = useRef(0);

  const load = useCallback(() => {
    const request = ++requestRef.current;
    apiRequest<ReviewView>(`/api/cohorts/${cohortId}/projects/${projectId}/review`)
      .then((v) => {
        if (requestRef.current !== request) return;
        setView(v);
        setError(null);
        setChecks([]);
        setNote('');
      })
      .catch((e: Error) => { if (requestRef.current === request) setError(e.message); });
  }, [cohortId, projectId]);

  useEffect(load, [load]);

  const decide = async (decision: 'verify' | 'changes'): Promise<void> => {
    setActionError(null);
    setBusy(true);
    try {
      await apiRequest(`/api/cohorts/${cohortId}/projects/${projectId}/review`, {
        method: 'POST',
        body: { decision, checks, note: note.trim() || undefined },
        fallback: 'Could not save your decision',
      });
      load();
    } catch (err) {
      setActionError(failureMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (error) return <><h1 className="sr-only">Review</h1><p className="text-sm text-destructive" role="alert">{error}</p></>;
  if (!view) return <p className="text-sm text-muted-foreground">Loading…</p>;

  const { project, showcase, queue, canReview } = view;
  const status = showcase?.reviewStatus ?? 'DRAFT';
  const open = status === 'SUBMITTED' && canReview;
  // The site the platform actually serves comes first; the link the student typed is shown apart when it differs.
  const deployedUrl = project.liveDeployment && !project.stoppedAt ? getProjectUrl(project.slug, project.liveDeployment.containerPort) : null;
  const liveUrl = deployedUrl ?? showcase?.liveUrl ?? null;
  const typedUrl = showcase?.liveUrl && showcase.liveUrl !== liveUrl ? showcase.liveUrl : null;
  const checksLeft = HUB_CHECKS.length - checks.length;
  const allTicked = checksLeft === 0;
  const shownChecks: string[] = open ? checks : (showcase?.reviewChecks ?? []);
  const others = queue.filter((q) => q.id !== project.id);

  return (
    <div className="space-y-6">
      <title>{`Review ${project.name}${TITLE_SUFFIX}`}</title>
      <div className="space-y-1">
        <Link href={`/dashboard/batches/${cohortId}`} className="text-sm text-muted-foreground hover:text-foreground">← Back to the batch</Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight">Review {project.name}</h1>
            <p className="text-sm text-muted-foreground">
              {project.user.name ?? project.user.email}
              {showcase?.submittedAt && ` · Submitted ${formatDate(showcase.submittedAt)}`}
              {' · '}{HUB_STATUS_LABELS[status]}
            </p>
          </div>
          {liveUrl && (
            <Button size="sm" variant="outline" asChild>
              <a href={liveUrl} target="_blank" rel="noopener noreferrer">
                <ExternalLink className="mr-1 h-4 w-4" aria-hidden />Open live project
              </a>
            </Button>
          )}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_16rem]">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader>
              <CardTitle as="h2" className="text-base">Showcase details</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              {showcase ? (
                <>
                  <p>{showcase.shortDescription}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {showcase.tags.map((t) => (
                      <Badge key={t} variant="outline" className="text-xs font-normal">{TAG_LABELS[t as ShowcaseTag] ?? t}</Badge>
                    ))}
                  </div>
                  {showcase.howBuilt && (
                    <div className="space-y-1">
                      <h3 className="font-medium">How it was built</h3>
                      <p className="whitespace-pre-wrap break-words text-muted-foreground">{showcase.howBuilt}</p>
                    </div>
                  )}
                  {liveUrl && <p className="truncate text-xs text-muted-foreground">{deployedUrl ? 'Deployed at' : 'Live link'}: {liveUrl}</p>}
                  {typedUrl && (
                    <p className="truncate text-xs text-muted-foreground">
                      Live link the student entered:{' '}
                      <a href={typedUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">{typedUrl}</a>
                    </p>
                  )}
                </>
              ) : (
                <p className="text-muted-foreground">The student has not written showcase details yet.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle as="h2" className="text-base">Four checks</CardTitle>
              <CardDescription>All four are needed for the badge.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {HUB_CHECKS.map((c) => (
                <label key={c.key} className={cn('flex items-start gap-3 rounded-md border p-3', open && 'cursor-pointer hover:bg-muted/50')}>
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4"
                    checked={shownChecks.includes(c.key)}
                    disabled={!open || busy}
                    onChange={(e) => setChecks((cur) => (e.target.checked ? [...cur, c.key] : cur.filter((k) => k !== c.key)))}
                  />
                  <span>
                    <span className="block text-sm font-medium">{c.label}</span>
                    <span className="block text-xs text-muted-foreground">{c.hint}</span>
                  </span>
                </label>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle as="h2" className="text-base">Your decision</CardTitle>
              <CardDescription>
                {status === 'VERIFIED' && showcase?.verifiedAt
                  ? `Verified on ${formatDate(showcase.verifiedAt)}.`
                  : status === 'CHANGES_REQUESTED'
                    ? 'Changes requested. The learner gets your note and can resubmit.'
                    : !canReview
                      ? 'Only an active mentor of this batch can decide.'
                      : status !== 'SUBMITTED'
                        ? 'This project has not been submitted for review.'
                        : allTicked ? 'Ready to verify.' : checksLeft === 1 ? '1 check left.' : `${checksLeft} checks left.`}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {open ? (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="review-note">Note for the learner</Label>
                    <Textarea id="review-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={3} />
                    <p className="text-xs text-muted-foreground">Needed when you request changes.</p>
                  </div>
                  {actionError && <p className="text-sm text-destructive" role="alert">{actionError}</p>}
                  <div className="flex flex-wrap gap-3">
                    <Button disabled={busy || !allTicked} onClick={() => { void decide('verify'); }}>
                      {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <BadgeCheck className="mr-2 h-4 w-4" />}Verify project
                    </Button>
                    <Button variant="outline" disabled={busy || !note.trim()} onClick={() => { void decide('changes'); }}>
                      Request changes
                    </Button>
                  </div>
                </>
              ) : showcase?.reviewNote ? (
                <blockquote className="rounded-md border-l-2 border-primary bg-muted/50 px-3 py-2 text-sm whitespace-pre-wrap">{showcase.reviewNote}</blockquote>
              ) : null}
            </CardContent>
          </Card>
        </div>

        <aside aria-labelledby="queue-heading" className="space-y-2">
          <h2 id="queue-heading" className="text-sm font-semibold">Your queue</h2>
          {others.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing else is waiting.</p>
          ) : (
            <ul className="space-y-2">
              {others.map((q) => (
                <li key={q.id}>
                  <Link href={`/dashboard/batches/${cohortId}/review/${q.id}`} className="block rounded-md border p-3 hover:bg-muted/50">
                    <span className="block text-sm font-medium">{q.name}</span>
                    <span className="block text-xs text-muted-foreground">{q.student}, ready to review</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>
    </div>
  );
}
