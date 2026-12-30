'use client';

import { use, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Archive, ArchiveRestore, ArrowLeft, FolderGit2, Link2, RefreshCw, UserPlus, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { CopyValue } from '@/components/ui/copy-value';
import { ConfirmDialog, type ConfirmAsk as Ask } from '@/components/ui/confirm-dialog';
import { apiRequest } from '@/lib/api-request';
import { JoiningPill, NoPasswordPill, RolePill, StagePill, batchStage, isJoinable } from '@/components/admin/batch-status';
import { formatDate } from '@/lib/utils';
import { AddStudentsDialog } from '@/components/features/add-students-dialog';
import { ADMIN_TITLE_SUFFIX } from '@/lib/json-ld';

interface Member {
  userId: string;
  role: 'STUDENT' | 'MENTOR';
  joinedAt: string;
  endedAt: string | null;
  projectCount: number;
  passwordSet: boolean;
  user: { email: string; name: string | null };
}

interface Detail {
  cohort: {
    id: string;
    name: string;
    program: string;
    startsAt: string;
    endsAt: string;
    joinCode: string;
    joinOpen: boolean;
    archivedAt: string | null;
    courseId: string | null;
  };
  members: Member[];
  projects: Array<{ id: string; name: string; user: { email: string; name: string | null } }>;
}

type Project = Detail['projects'][number];

/** The fields of GET /api/admin/cohorts/[cohortId]/projects/[projectId] the move picker uses. */
interface BatchOption {
  id: string;
  name: string;
  program: string;
}

type MemberFilter = 'all' | 'students' | 'mentors' | 'left';

/** The fields of GET /api/admin/users the mentor picker uses. */
interface PlatformUser {
  id: string;
  email: string;
  name: string | null;
  mustResetPassword: boolean;
  suspendedAt: string | null;
}

const DAY_MS = 86_400_000;
// Further out than this, a date reads better than a day count.
const COUNTDOWN_MAX_DAYS = 60;

const MEMBER_FILTERS: { key: MemberFilter; label: string; match: (m: Member) => boolean }[] = [
  { key: 'all', label: 'All', match: () => true },
  { key: 'students', label: 'Students', match: (m) => !m.endedAt && m.role === 'STUDENT' },
  { key: 'mentors', label: 'Mentors', match: (m) => !m.endedAt && m.role === 'MENTOR' },
  { key: 'left', label: 'Left', match: (m) => !!m.endedAt },
];

/** "Ends in 12 days", "Starts in 3 days", "Ends 30 Jun 2027", "Ended 2 Jan 2027". */
function timeline(cohort: Detail['cohort']): { label: string; value: string } {
  const stage = batchStage(cohort);
  const daysUntil = (iso: string): number => Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / DAY_MS));
  if (stage === 'Archived') return { label: 'Archived', value: formatDate(cohort.archivedAt as string) };
  if (stage === 'Ended') return { label: 'Ended', value: formatDate(cohort.endsAt) };
  const [verb, iso] = stage === 'Upcoming' ? ['Starts', cohort.startsAt] : ['Ends', cohort.endsAt];
  const days = daysUntil(iso);
  if (days > COUNTDOWN_MAX_DAYS) return { label: verb, value: formatDate(iso) };
  return { label: `${verb} in`, value: days === 1 ? '1 day' : `${days} days` };
}

function Stat({ label, value }: { label: string; value: string | number }): React.ReactElement {
  return (
    <div className="rounded-lg border px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
    </div>
  );
}

export default function AdminBatchPage({ params }: { params: Promise<{ cohortId: string }> }): React.ReactElement {
  const { cohortId } = use(params);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [acting, setActing] = useState(false);
  const [mentorEmail, setMentorEmail] = useState('');
  const [filter, setFilter] = useState<MemberFilter>('all');
  const [dialog, setDialog] = useState<'join' | 'mentor' | 'students' | null>(null);
  // Null until loaded, and left null if loading fails: the email field still works on its own.
  const [platformUsers, setPlatformUsers] = useState<PlatformUser[] | null>(null);
  const [moving, setMoving] = useState<Project | null>(null);
  const [moveTo, setMoveTo] = useState('');
  // The batches the server would accept for this project, fetched each time the move dialog opens; null while loading.
  const [batches, setBatches] = useState<BatchOption[] | null>(null);
  const [batchesError, setBatchesError] = useState<string | null>(null);
  // Counts opens, so the answer for a dialog that was closed and reopened meanwhile is dropped.
  const moveRequest = useRef(0);
  const [ask, setAsk] = useState<Ask | null>(null);
  // For the course picker; it stays hidden if loading fails.
  const [courses, setCourses] = useState<{ id: string; name: string }[] | null>(null);

  useEffect(() => {
    apiRequest<{ id: string; name: string }[]>('/api/admin/courses').then(setCourses).catch(() => {});
  }, []);

  const load = useCallback(() => apiRequest<Detail>(`/api/admin/cohorts/${cohortId}`).then(setDetail), [cohortId]);

  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
  }, [load]);

  // After an action the page stays, with any open dialog (and its one-time links); a failed reload is only reported.
  const reload = (): void => {
    load().catch((e: Error) => toast.error(e.message));
  };

  // Throws on failure, so a confirm dialog can show it.
  const confirmedRun = async (fn: () => Promise<unknown>, done: string): Promise<void> => {
    setActing(true);
    try {
      await fn();
      toast.success(done);
      reload();
    } finally {
      setActing(false);
    }
  };
  // Resolves to whether the action worked; errors are shown as a toast.
  const run = (fn: () => Promise<unknown>, done: string): Promise<boolean> =>
    confirmedRun(fn, done).then(() => true, (e: Error) => {
      toast.error(e.message);
      return false;
    });

  if (error) return <p className="text-sm text-destructive" role="alert">{error}</p>;
  if (!detail) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const { cohort, members, projects } = detail;
  const patch = (body: Record<string, unknown>) => apiRequest(`/api/admin/cohorts/${cohortId}`, { method: 'PATCH', body });
  const stage = batchStage(cohort);
  const joinable = isJoinable(cohort);
  const count = (key: MemberFilter): number => members.filter(MEMBER_FILTERS.find((f) => f.key === key)!.match).length;
  const shown = members.filter(MEMBER_FILTERS.find((f) => f.key === filter)!.match);
  const when = timeline(cohort);
  const activeIds = new Set(members.filter((m) => !m.endedAt).map((m) => m.userId));
  // Same rule the server enforces: a password they chose, not suspended, and not already in this batch.
  const candidates = (platformUsers ?? []).filter((u) => !u.mustResetPassword && !u.suspendedAt && !activeIds.has(u.id));
  const noCandidates = platformUsers !== null && candidates.length === 0;

  const openMentorDialog = (): void => {
    setDialog('mentor');
    if (platformUsers === null) {
      apiRequest<PlatformUser[]>('/api/admin/users').then(setPlatformUsers).catch(() => { /* fall back to typing an email */ });
    }
  };

  const openMoveDialog = (p: Project): void => {
    const request = ++moveRequest.current;
    setMoving(p);
    setMoveTo('');
    setBatches(null);
    setBatchesError(null);
    apiRequest<BatchOption[]>(`/api/admin/cohorts/${cohortId}/projects/${p.id}`)
      .then((d) => { if (request === moveRequest.current) setBatches(d); })
      .catch((e: Error) => { if (request === moveRequest.current) setBatchesError(e.message); });
  };

  const toggleArchive = (): void => {
    if (cohort.archivedAt) {
      void run(() => patch({ archived: false }), 'Batch restored');
      return;
    }
    setAsk({
      title: `Archive ${cohort.name}?`,
      description: 'Nobody can join, new projects are not added to it, and mentors lose access. Sites keep running.',
      confirmLabel: 'Archive batch',
      onConfirm: () => confirmedRun(() => patch({ archived: true }), 'Batch archived'),
    });
  };

  return (
    <div className="space-y-6">
      <title>{`${cohort.name}${ADMIN_TITLE_SUFFIX}`}</title>
      <div className="space-y-3">
        <Link href="/dashboard/admin/batches" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" aria-hidden />Batches
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-2xl font-bold">{cohort.name}</h2>
              <StagePill stage={stage} />
              <JoiningPill open={joinable} long />
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              {cohort.program} · {formatDate(cohort.startsAt)} – {formatDate(cohort.endsAt)}
            </p>
            {courses && courses.length > 0 && (
              <div className="mt-2 flex items-center gap-2 text-sm">
                <label htmlFor="batch-course" className="text-muted-foreground">Course page</label>
                <select
                  id="batch-course"
                  value={cohort.courseId ?? ''}
                  disabled={acting}
                  onChange={(e) => void run(() => patch({ courseId: e.target.value || null }), 'Course updated')}
                  className="rounded-md border bg-background px-2 py-1 text-base md:text-sm"
                >
                  <option value="">None</option>
                  {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" asChild>
              <Link href={`/dashboard/batches/${cohort.id}`}><FolderGit2 className="mr-1 h-4 w-4" aria-hidden />Projects and build logs</Link>
            </Button>
            <Button variant="outline" disabled={acting} onClick={toggleArchive}>
              {cohort.archivedAt
                ? <><ArchiveRestore className="mr-1 h-4 w-4" aria-hidden />Restore batch</>
                : <><Archive className="mr-1 h-4 w-4" aria-hidden />Archive batch</>}
            </Button>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Students" value={count('students')} />
        <Stat label="Mentors" value={count('mentors')} />
        <Stat label="Projects" value={projects.length} />
        <Stat label={when.label} value={when.value} />
      </div>

      <section className="space-y-3" aria-labelledby="members-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="members-heading" className="text-base font-semibold">Members</h3>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => setDialog('join')}>
              <Link2 className="mr-1 h-4 w-4" aria-hidden />Join link
              {/* A quiet reminder that the link currently works. */}
              {joinable && <span className="ml-1.5 h-1.5 w-1.5 rounded-full bg-green-500" aria-label="open" />}
            </Button>
            <Button variant="outline" size="sm" onClick={openMentorDialog}>
              <UserPlus className="mr-1 h-4 w-4" aria-hidden />Add mentor
            </Button>
            {/* Current members only, like the counts above. */}
            <Button variant="outline" size="sm" asChild>
              <a href={`/api/admin/users/export?cohortId=${cohortId}`} download>Export CSV</a>
            </Button>
            {!cohort.archivedAt && (
              <Button size="sm" onClick={() => setDialog('students')}>
                <Users className="mr-1 h-4 w-4" aria-hidden />Add students
              </Button>
            )}
          </div>
        </div>

        <div className="inline-flex rounded-lg border p-0.5" role="group" aria-label="Show members">
          {MEMBER_FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${filter === f.key ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {f.label} <span className="tabular-nums opacity-70">{count(f.key)}</span>
            </button>
          ))}
        </div>

        <div className="relative overflow-x-auto rounded-lg border">
          {/* relative: keeps the sr-only caption inside the scroll box, so phones get no page-wide scroll. */}
          <table className="w-full text-sm border-collapse">
            <caption className="sr-only">Members of {cohort.name}</caption>
            <thead className="bg-muted/40">
              <tr className="border-b text-left text-muted-foreground">
                <th className="px-4 py-2 font-medium">Person</th>
                <th className="w-28 px-4 py-2 font-medium">Role</th>
                <th className="hidden w-36 px-4 py-2 font-medium sm:table-cell">Joined</th>
                <th className="w-24 px-4 py-2 text-right font-medium">Projects</th>
                <th className="w-44 px-4 py-2 text-right font-medium"><span className="sr-only">Status or action</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((m) => (
                <tr key={m.userId} className={`border-b last:border-0 ${m.endedAt ? 'text-muted-foreground' : ''}`}>
                  <td className="min-w-48 px-4 py-3">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-medium">{m.user.name ?? m.user.email}</span>
                      {!m.passwordSet && <NoPasswordPill />}
                    </div>
                    {m.user.name && <div className="text-xs text-muted-foreground">{m.user.email}</div>}
                  </td>
                  <td className="px-4 py-3"><RolePill role={m.role} /></td>
                  <td className="hidden whitespace-nowrap px-4 py-3 text-xs sm:table-cell">{formatDate(m.joinedAt)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{m.projectCount}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-right">
                    {m.endedAt ? (
                      <span className="text-xs">Left {formatDate(m.endedAt)}</span>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={acting}
                        onClick={() => setAsk({
                          title: `End ${m.user.email}'s membership?`,
                          description: 'Their projects stay in the batch.',
                          confirmLabel: 'End membership',
                          destructive: true,
                          onConfirm: () => confirmedRun(() => apiRequest(`/api/admin/cohorts/${cohortId}/members/${m.userId}`, { method: 'DELETE' }), 'Membership ended'),
                        })}
                        className="text-muted-foreground hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950 dark:hover:text-red-400"
                      >
                        End membership
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
              {shown.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-muted-foreground">
                    {members.length === 0 ? (
                      <div className="space-y-3">
                        <p>Nobody has joined yet.</p>
                        <div className="flex flex-wrap justify-center gap-2">
                          <Button variant="outline" size="sm" onClick={() => setDialog('join')}><Link2 className="mr-1 h-4 w-4" aria-hidden />Share join link</Button>
                          {!cohort.archivedAt && (
                            <Button variant="outline" size="sm" onClick={() => setDialog('students')}><Users className="mr-1 h-4 w-4" aria-hidden />Add students</Button>
                          )}
                        </div>
                      </div>
                    ) : 'Nobody here.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-3" aria-labelledby="projects-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="projects-heading" className="text-base font-semibold">Projects</h3>
          <Button variant="outline" size="sm" asChild>
            <a href={`/api/admin/projects/export?cohortId=${cohortId}`} download>Export CSV</a>
          </Button>
        </div>
        <div className="relative overflow-x-auto rounded-lg border">
          {/* relative: keeps the sr-only caption inside the scroll box, so phones get no page-wide scroll. */}
          <table className="w-full text-sm border-collapse">
            <caption className="sr-only">Projects in {cohort.name}</caption>
            <thead className="bg-muted/40">
              <tr className="border-b text-left text-muted-foreground">
                <th className="px-4 py-2 font-medium">Project</th>
                <th className="px-4 py-2 font-medium">Owner</th>
                <th className="w-44 px-4 py-2 text-right font-medium"><span className="sr-only">Action</span></th>
              </tr>
            </thead>
            <tbody>
              {projects.map((p) => (
                <tr key={p.id} className="border-b last:border-0">
                  <td className="min-w-40 px-4 py-3 font-medium">{p.name}</td>
                  <td className="min-w-48 px-4 py-3">
                    <div>{p.user.name ?? p.user.email}</div>
                    {p.user.name && <div className="text-xs text-muted-foreground">{p.user.email}</div>}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-right">
                    <Button variant="ghost" size="sm" disabled={acting} onClick={() => openMoveDialog(p)} className="text-muted-foreground">
                      Move to batch…
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={acting}
                      onClick={() => setAsk({
                        title: `Remove ${p.name} from ${cohort.name}?`,
                        description: 'Its mentors lose access. The student can add it again unless you end their membership first. To take it out for good: End membership, then Remove from batch.',
                        confirmLabel: 'Remove from batch',
                        destructive: true,
                        onConfirm: () => confirmedRun(() => apiRequest(`/api/admin/cohorts/${cohortId}/projects/${p.id}`, { method: 'DELETE' }), 'Project removed from batch'),
                      })}
                      className="text-muted-foreground hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950 dark:hover:text-red-400"
                    >
                      Remove from batch
                    </Button>
                  </td>
                </tr>
              ))}
              {projects.length === 0 && (
                <tr>
                  <td colSpan={3} className="px-4 py-10 text-center text-muted-foreground">No projects in this batch yet.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <Dialog open={dialog === 'join'} onOpenChange={(open) => setDialog(open ? 'join' : null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader className="mb-4">
            <div className="flex items-center gap-2">
              <DialogTitle>Join link</DialogTitle>
              <JoiningPill open={joinable} />
            </div>
            <DialogDescription>Students sign up and join with this link, even when sign-up is closed. Get a new link if it leaks.</DialogDescription>
          </DialogHeader>
          <div className="min-w-0 space-y-3">
            {/* Rendered only after the client fetch, so window is defined. */}
            <CopyValue label="Join link" value={`${window.location.origin}/join/${cohort.joinCode}`} />
            {(stage === 'Ended' || stage === 'Archived') && (
              <p className="text-xs text-muted-foreground">The link doesn&apos;t work because the batch has {stage === 'Ended' ? 'ended' : 'been archived'}.</p>
            )}
          </div>
          <DialogFooter className="mt-4 gap-2 sm:justify-start">
            <Button variant="outline" size="sm" disabled={acting} onClick={() => void run(() => patch({ joinOpen: !cohort.joinOpen }), cohort.joinOpen ? 'Joining closed' : 'Joining opened')}>
              {cohort.joinOpen ? 'Close joining' : 'Open joining'}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={acting}
              onClick={() => setAsk({
                title: 'Get a new join link?',
                description: 'The current link stops working immediately.',
                confirmLabel: 'Get new link',
                onConfirm: () => confirmedRun(() => apiRequest(`/api/admin/cohorts/${cohortId}/join-code`, { method: 'POST' }), 'New join link ready'),
              })}
            >
              <RefreshCw className="mr-1 h-3.5 w-3.5" aria-hidden />New link
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!moving} onOpenChange={(open) => { if (!open) setMoving(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader className="mb-4">
            <DialogTitle>Move to another batch</DialogTitle>
            <DialogDescription>
              Moves {moving?.name} out of {cohort.name}. Only batches its owner is a current student in are listed. Deployments and the site are not touched.
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!moving) return;
              const to = batches?.find((b) => b.id === moveTo);
              void run(
                () => apiRequest(`/api/admin/cohorts/${cohortId}/projects/${moving.id}`, { method: 'PATCH', body: { toCohortId: moveTo } }),
                `Moved ${moving.name} to ${to?.name ?? 'the other batch'}`,
              ).then((ok) => { if (ok) setMoving(null); });
            }}
          >
            <div className="space-y-2">
              <Label htmlFor="move-target">Batch</Label>
              <select
                id="move-target"
                required
                disabled={!batches}
                value={moveTo}
                onChange={(e) => setMoveTo(e.target.value)}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-base md:text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
              >
                <option value="">
                  {batchesError ? 'Could not load batches' : !batches ? 'Loading batches…' : batches.length ? 'Choose a batch…' : 'Its owner is not a student in any other batch'}
                </option>
                {batches?.map((b) => <option key={b.id} value={b.id}>{b.name} · {b.program}</option>)}
              </select>
              {batchesError && <p className="text-sm text-destructive" role="alert">{batchesError}</p>}
            </div>
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={() => setMoving(null)}>Cancel</Button>
              <Button type="submit" disabled={acting || !moveTo}>{acting ? 'Moving…' : 'Move'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AddStudentsDialog
        cohortId={cohortId}
        open={dialog === 'students'}
        onOpenChange={(open) => setDialog(open ? 'students' : null)}
        onDone={reload}
      />

      {ask && <ConfirmDialog {...ask} onClose={() => setAsk(null)} />}

      <Dialog open={dialog === 'mentor'} onOpenChange={(open) => setDialog(open ? 'mentor' : null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader className="mb-4">
            <DialogTitle>Add a mentor</DialogTitle>
            <DialogDescription>Mentors see this batch&apos;s projects, private sites and build logs, read-only. Pick someone with an Entrify account who has set their own password.</DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => apiRequest(`/api/admin/cohorts/${cohortId}/mentors`, { method: 'POST', body: { email: mentorEmail } }), `Added ${mentorEmail}`)
                .then((ok) => { if (ok) { setMentorEmail(''); setDialog(null); } });
            }}
          >
            <div className="space-y-2">
              <Label htmlFor="mentor-email">Email</Label>
              <Input
                id="mentor-email"
                type="email"
                required
                autoFocus
                autoComplete="off"
                list="mentor-candidates"
                aria-describedby={noCandidates ? 'mentor-email-hint' : undefined}
                placeholder="Start typing a name or email"
                value={mentorEmail}
                onChange={(e) => setMentorEmail(e.target.value)}
              />
              <datalist id="mentor-candidates">
                {candidates.map((u) => <option key={u.id} value={u.email} label={u.name ?? undefined} />)}
              </datalist>
              {noCandidates && (
                <p id="mentor-email-hint" className="text-xs text-muted-foreground">
                  Nobody else can be added right now: invited people appear here once they&apos;ve set their password.
                </p>
              )}
            </div>
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
              <Button type="submit" disabled={acting}>{acting ? 'Adding…' : 'Add mentor'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
