/**
 * Project hub: learners submit a batch project for review, an active mentor of the batch verifies
 * it (or asks for changes), and only verified projects of consenting learners go public.
 * Status lives on ProjectShowcase (reviewStatus …); consents live on User.
 */
import type { Prisma, Project, ProjectShowcase, User } from '@prisma/client';
import { showcaseRepository, type IShowcaseRepository } from '@/repositories/showcase.repository';
import { projectRepository, type IProjectRepository } from '@/repositories/project.repository';
import { userRepository, type IUserRepository } from '@/repositories/user.repository';
import { auditLogRepository, type IAuditLogRepository } from '@/repositories/audit-log.repository';
import type { CohortProjectRow } from '@/repositories/cohort.repository';
import { cohortService, type CohortService, type CohortViewer } from '@/services/cohort/cohort.service';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import { HUB_CHECK_KEYS } from '@/lib/hub-checks';
import { createLogger } from '@/lib/logger';
import type { ReviewDecisionDto, UpdateProfileDto } from '@/validators/hub.validator';

const log = createLogger('hub');

export interface HubProfile {
  name: string | null;
  handle: string | null;
  bio: string | null;
  publicProfileAt: Date | null;
  showCourseAt: Date | null;
  mentorNameConsentAt: Date | null;
  /** Mentors an active batch: shows the "name me on verified pages" switch. */
  isMentor: boolean;
}

/** GET /api/projects/[id]/showcase/submit */
export interface HubStatus {
  canSubmit: boolean;
  /** Why Submit would fail; null when it would work or the entry is already waiting or verified. */
  reason: string | null;
  /** On Explore right now, by the same rule the public pages use. */
  listed: boolean;
  /** Why it is not on Explore; null when it is. */
  listedReason: string | null;
}

export interface ReviewView {
  project: CohortProjectRow;
  showcase: ProjectShowcase | null;
  /** The batch's projects waiting for review, oldest submission first. */
  queue: { id: string; name: string; student: string; submittedAt: Date | null }[];
  /** An active mentor of the batch who does not own the project. Admins can look but not decide. */
  canReview: boolean;
}

const toProfile = (u: User, isMentor: boolean): HubProfile => ({
  name: u.name,
  handle: u.handle,
  bio: u.bio,
  publicProfileAt: u.publicProfileAt,
  showCourseAt: u.showCourseAt,
  mentorNameConsentAt: u.mentorNameConsentAt,
  isMentor,
});

/** Turning a consent on keeps the first date it was given; off clears it. */
const consent = (on: boolean | undefined, current: Date | null): Date | null | undefined =>
  on === undefined ? undefined : on ? (current ?? new Date()) : null;

export class HubService {
  constructor(
    private readonly showcases: Pick<IShowcaseRepository, 'findByProjectId' | 'setReview' | 'isHubVisible'>,
    private readonly projects: Pick<IProjectRepository, 'findById'>,
    private readonly users: Pick<IUserRepository, 'findById' | 'updateProfile' | 'isHandleTaken'>,
    private readonly cohorts: Pick<CohortService, 'myMemberships' | 'canMentorView' | 'listProjects'>,
    private readonly auditLog: Pick<IAuditLogRepository, 'create'>,
  ) {}

  // ── Public profile ───────────────────────────────────────────────────────

  async getProfile(userId: string): Promise<HubProfile> {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundError('User');
    return toProfile(user, await this.isMentor(userId));
  }

  async updateProfile(userId: string, dto: UpdateProfileDto): Promise<HubProfile> {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundError('User');
    const handle = dto.handle === undefined ? user.handle : dto.handle;
    const publicProfileAt = consent(dto.publicProfile, user.publicProfileAt);
    // The portfolio lives at /u/<handle>, so going public needs one.
    const isPublic = publicProfileAt === undefined ? user.publicProfileAt !== null : publicProfileAt !== null;
    if (isPublic && !handle) {
      throw new ValidationError('Pick a portfolio address before showing your profile');
    }
    const data: Prisma.UserUpdateInput = {
      ...(dto.name !== undefined ? { name: dto.name } : {}),
      ...(dto.handle !== undefined ? { handle: dto.handle } : {}),
      ...(dto.bio !== undefined ? { bio: dto.bio } : {}),
      ...(publicProfileAt !== undefined ? { publicProfileAt } : {}),
      ...(dto.showCourse !== undefined ? { showCourseAt: consent(dto.showCourse, user.showCourseAt) } : {}),
      ...(dto.mentorNameConsent !== undefined ? { mentorNameConsentAt: consent(dto.mentorNameConsent, user.mentorNameConsentAt) } : {}),
    };
    const updated = await this.users.updateProfile(userId, data);
    return toProfile(updated, await this.isMentor(userId));
  }

  async isHandleAvailable(handle: string, userId: string): Promise<boolean> {
    return !(await this.users.isHandleTaken(handle, userId));
  }

  private async isMentor(userId: string): Promise<boolean> {
    return (await this.cohorts.myMemberships(userId)).some((m) => m.role === 'MENTOR');
  }

  // ── Learner ──────────────────────────────────────────────────────────────

  /**
   * Sends a batch project to its mentors. The owner must be a current student of the project's
   * batch, the project public, and the showcase details filled in. Resubmitting after a change
   * request is the same call.
   */
  async submit(projectId: string, userId: string): Promise<ProjectShowcase> {
    const { project, showcase, blocker } = await this.submitState(projectId, userId);
    if (blocker) throw new ValidationError(blocker);
    // The old change-request note would read as a comment on the new submission.
    const moved = await this.showcases.setReview(projectId, ['DRAFT', 'CHANGES_REQUESTED'], { reviewStatus: 'SUBMITTED', submittedAt: new Date(), reviewNote: null });
    if (!moved) throw new ConflictError(showcase?.reviewStatus === 'VERIFIED' ? 'This project is already verified' : 'This project is already waiting for review');
    await this.audit('HUB_SUBMITTED', project.slug, userId, projectId);
    return this.reload(projectId);
  }

  /** For the Publish tab: whether Submit would work right now, and why not. */
  async status(projectId: string, userId: string): Promise<HubStatus> {
    const { project, showcase, blocker } = await this.submitState(projectId, userId);
    const waiting = showcase && !['DRAFT', 'CHANGES_REQUESTED'].includes(showcase.reviewStatus);
    const listed = await this.showcases.isHubVisible(projectId);
    return { canSubmit: !blocker && !waiting, reason: blocker, listed, listedReason: listed ? null : await this.hiddenReason(project, showcase) };
  }

  /** Why the hub hides an entry, in the order the owner would fix things. Mirrors HUB_VISIBLE. */
  private async hiddenReason(project: Project, showcase: ProjectShowcase | null): Promise<string> {
    if (!showcase?.isPublished) return 'Publish the listing to show it on Explore';
    if (!project.cohortId) return 'Only projects in a batch can be verified, so this one can’t appear on Explore';
    if (showcase.reviewStatus === 'SUBMITTED') return 'Waiting for mentor verification';
    if (showcase.reviewStatus !== 'VERIFIED') return 'Submit it for mentor review to show it on Explore';
    if (!(await this.users.findById(project.userId))?.publicProfileAt) return 'Turn on your public profile in Settings to show it on Explore';
    if (project.isPrivate) return 'Make the project public to show it on Explore';
    if (project.stoppedAt) return 'The site is stopped, so it is hidden from Explore';
    if (project.unhealthySince) return 'The site is not responding, so it is hidden from Explore';
    return 'Not on Explore right now';
  }

  /** The one place the submit rules live: the first one the project fails, or null. */
  private async submitState(projectId: string, userId: string): Promise<{ project: Project; showcase: ProjectShowcase | null; blocker: string | null }> {
    const project = await this.projects.findById(projectId);
    if (!project || project.userId !== userId) throw new NotFoundError('Project');
    const showcase = await this.showcases.findByProjectId(projectId);
    let blocker: string | null = null;
    if (!project.cohortId) blocker = 'Only projects in a batch can be reviewed';
    // Also covers a batch that was archived and batches being switched off: myMemberships drops both.
    else if (!(await this.cohorts.myMemberships(userId)).some((m) => m.cohortId === project.cohortId && m.role === 'STUDENT')) {
      blocker = 'You are not a current student in this project’s batch';
    } else if (project.isPrivate) blocker = 'Make the project public before submitting it';
    else if (!showcase?.shortDescription.trim() || showcase.tags.length === 0) blocker = 'Save a short description and at least one skill first';
    return { project, showcase, blocker };
  }

  /** Takes a submission back before a mentor decides, so the owner can keep editing. */
  async withdraw(projectId: string, userId: string): Promise<ProjectShowcase> {
    const project = await this.projects.findById(projectId);
    if (!project || project.userId !== userId) throw new NotFoundError('Project');
    if (!(await this.showcases.setReview(projectId, ['SUBMITTED'], { reviewStatus: 'DRAFT' }))) {
      throw new ConflictError('This project is not waiting for review');
    }
    await this.audit('HUB_WITHDRAWN', project.slug, userId, projectId);
    return this.reload(projectId);
  }

  // ── Mentor ───────────────────────────────────────────────────────────────

  /** The review page. Mentors of the batch and admins may look (CohortService.listProjects checks); others get a 404. */
  async reviewView(cohortId: string, projectId: string, viewer: CohortViewer): Promise<ReviewView> {
    const rows = await this.cohorts.listProjects(cohortId, viewer);
    const project = rows.find((r) => r.id === projectId);
    if (!project) throw new NotFoundError('Project');
    const queue = rows
      .filter((r) => r.showcase?.reviewStatus === 'SUBMITTED')
      .sort((a, b) => (a.showcase?.submittedAt?.getTime() ?? 0) - (b.showcase?.submittedAt?.getTime() ?? 0))
      .map((r) => ({ id: r.id, name: r.name, student: r.user.name ?? r.user.email, submittedAt: r.showcase?.submittedAt ?? null }));
    const canReview = project.user.id !== viewer.userId && (await this.cohorts.canMentorView(cohortId, viewer.userId));
    return { project, showcase: await this.showcases.findByProjectId(projectId), queue, canReview };
  }

  /**
   * A mentor's decision. Only an active mentor of the project's batch, never its owner, and only
   * while it is SUBMITTED. Verifying needs all four checks; asking for changes needs a note.
   */
  async decide(cohortId: string, projectId: string, mentorId: string, dto: ReviewDecisionDto): Promise<ProjectShowcase> {
    const project = await this.projects.findById(projectId);
    if (!project || project.cohortId !== cohortId || project.userId === mentorId || !(await this.cohorts.canMentorView(cohortId, mentorId))) {
      throw new NotFoundError('Project');
    }
    const checks = HUB_CHECK_KEYS.filter((k) => dto.checks.includes(k));
    const now = new Date();
    let data: Prisma.ProjectShowcaseUncheckedUpdateManyInput;
    if (dto.decision === 'verify') {
      if (checks.length !== HUB_CHECK_KEYS.length) throw new ValidationError('All four checks are needed for the badge');
      data = { reviewStatus: 'VERIFIED', verifiedAt: now, reviewedAt: now, reviewerId: mentorId, reviewChecks: checks, reviewNote: dto.note || null };
    } else {
      data = { reviewStatus: 'CHANGES_REQUESTED', reviewedAt: now, reviewerId: mentorId, reviewChecks: checks, reviewNote: dto.note };
    }
    if (!(await this.showcases.setReview(projectId, ['SUBMITTED'], data))) {
      throw new ConflictError('This project is no longer waiting for review. Reload the page.');
    }
    await this.audit(dto.decision === 'verify' ? 'HUB_VERIFIED' : 'HUB_CHANGES_REQUESTED', project.slug, mentorId, projectId);
    return this.reload(projectId);
  }

  // ── Admin (callers must require CONTRIBUTOR) ─────────────────────────────

  /** Takes the badge off: back to DRAFT, off the hub until a mentor verifies it again. */
  async removeBadge(projectId: string, actorId: string): Promise<ProjectShowcase> {
    const project = await this.projects.findById(projectId);
    if (!project) throw new NotFoundError('Project');
    if (!(await this.showcases.setReview(projectId, ['VERIFIED'], { reviewStatus: 'DRAFT', verifiedAt: null, reviewChecks: [], reviewNote: null }))) {
      throw new ConflictError('This project is not verified');
    }
    await this.audit('HUB_BADGE_REMOVED', project.slug, actorId, projectId);
    return this.reload(projectId);
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  private async reload(projectId: string): Promise<ProjectShowcase> {
    const showcase = await this.showcases.findByProjectId(projectId);
    if (!showcase) throw new NotFoundError('Showcase');
    return showcase;
  }

  /** Same rule as the other audits: a failed audit write never undoes the decision. */
  private async audit(action: string, targetKey: string, userId: string, projectId: string): Promise<void> {
    await this.auditLog
      .create({ action, targetKey, userId, projectId })
      .catch((err: unknown) => log.error('Failed to write audit log', { action, projectId, error: String(err) }));
  }
}

export const hubService = new HubService(showcaseRepository, projectRepository, userRepository, cohortService, auditLogRepository);
