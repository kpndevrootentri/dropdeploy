import { HubService } from '@/services/hub/hub.service';
import { HUB_CHECK_KEYS } from '@/lib/hub-checks';

const project = (over: Record<string, unknown> = {}) => ({ id: 'p1', slug: 'shop', userId: 'learner', cohortId: 'c1', isPrivate: false, ...over });
const showcase = (over: Record<string, unknown> = {}) => ({ projectId: 'p1', shortDescription: 'A shop', tags: ['wordpress'], reviewStatus: 'DRAFT', ...over });
const user = (over: Record<string, unknown> = {}) => ({
  id: 'learner', name: null, handle: null, bio: null, publicProfileAt: null, showCourseAt: null, mentorNameConsentAt: null, ...over,
});

function setup(opts: {
  project?: unknown; showcase?: unknown; memberships?: unknown[]; mentor?: boolean; moved?: boolean; user?: unknown; rows?: unknown[]; visible?: boolean;
} = {}) {
  const showcases = {
    findByProjectId: jest.fn(async () => (opts.showcase === undefined ? showcase() : opts.showcase)),
    setReview: jest.fn(async () => opts.moved ?? true),
    isHubVisible: jest.fn(async () => opts.visible ?? false),
  };
  const projects = { findById: jest.fn(async () => (opts.project === undefined ? project() : opts.project)) };
  const users = {
    findById: jest.fn(async () => (opts.user === undefined ? user() : opts.user)),
    updateProfile: jest.fn(async (_id: string, data: Record<string, unknown>) => ({ ...user(), ...(opts.user as object), ...data })),
    isHandleTaken: jest.fn(async () => false),
  };
  const cohorts = {
    myMemberships: jest.fn(async () => opts.memberships ?? [{ cohortId: 'c1', role: 'STUDENT' }]),
    canMentorView: jest.fn(async () => opts.mentor ?? true),
    listProjects: jest.fn(async () => opts.rows ?? []),
  };
  const auditLog = { create: jest.fn(async () => ({})) };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const service = new HubService(showcases as any, projects as any, users as any, cohorts as any, auditLog as any);
  return { service, showcases, users, cohorts, auditLog };
}

describe('HubService.submit', () => {
  it('sends a ready batch project to review and audits it', async () => {
    const { service, showcases, auditLog } = setup();
    await service.submit('p1', 'learner');
    // The old change-request note is cleared, so it doesn't show under "Waiting for your mentor".
    expect(showcases.setReview).toHaveBeenCalledWith('p1', ['DRAFT', 'CHANGES_REQUESTED'], expect.objectContaining({ reviewStatus: 'SUBMITTED', reviewNote: null }));
    expect(auditLog.create).toHaveBeenCalledWith({ action: 'HUB_SUBMITTED', targetKey: 'shop', userId: 'learner', projectId: 'p1' });
  });

  it('hides projects the user does not own', async () => {
    await expect(setup().service.submit('p1', 'someone-else')).rejects.toMatchObject({ statusCode: 404 });
  });

  it.each([
    ['not in a batch', { project: project({ cohortId: null }) }, 'Only projects in a batch can be reviewed'],
    ['no longer a student there', { memberships: [{ cohortId: 'c1', role: 'MENTOR' }] }, 'You are not a current student in this project’s batch'],
    ['a student of another batch', { memberships: [{ cohortId: 'c2', role: 'STUDENT' }] }, 'You are not a current student in this project’s batch'],
    ['private', { project: project({ isPrivate: true }) }, 'Make the project public before submitting it'],
    ['without showcase details', { showcase: null }, 'Save a short description and at least one skill first'],
    ['without tags', { showcase: showcase({ tags: [] }) }, 'Save a short description and at least one skill first'],
  ])('refuses a project %s', async (_label, opts, message) => {
    const { service, showcases } = setup(opts);
    await expect(service.submit('p1', 'learner')).rejects.toMatchObject({ statusCode: 400, message });
    expect(showcases.setReview).not.toHaveBeenCalled();
  });

  it('refuses a second submission with 409', async () => {
    const { service } = setup({ moved: false, showcase: showcase({ reviewStatus: 'SUBMITTED' }) });
    await expect(service.submit('p1', 'learner')).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe('HubService.status', () => {
  it('allows submitting a ready draft', async () => {
    expect(await setup().service.status('p1', 'learner')).toMatchObject({ canSubmit: true, reason: null });
  });

  it('gives the reason Submit would fail, e.g. after the student left the batch or it was archived', async () => {
    expect(await setup({ memberships: [] }).service.status('p1', 'learner'))
      .toMatchObject({ canSubmit: false, reason: 'You are not a current student in this project’s batch' });
    expect(await setup({ showcase: null }).service.status('p1', 'learner'))
      .toMatchObject({ canSubmit: false, reason: 'Save a short description and at least one skill first' });
  });

  it('cannot submit what is already waiting or verified, with no reason to show', async () => {
    expect(await setup({ showcase: showcase({ reviewStatus: 'SUBMITTED' }) }).service.status('p1', 'learner')).toMatchObject({ canSubmit: false, reason: null });
  });

  it('says "listed" only when the hub shows it', async () => {
    expect(await setup({ visible: true, showcase: showcase({ isPublished: true, reviewStatus: 'VERIFIED' }) }).service.status('p1', 'learner'))
      .toMatchObject({ listed: true, listedReason: null });
  });

  it.each([
    ['not published', {}, 'Publish the listing to show it on Explore'],
    ['outside a batch', { project: project({ cohortId: null }), showcase: showcase({ isPublished: true }) }, 'Only projects in a batch can be verified, so this one can’t appear on Explore'],
    ['waiting for a mentor', { showcase: showcase({ isPublished: true, reviewStatus: 'SUBMITTED' }) }, 'Waiting for mentor verification'],
    ['verified without a public profile', { showcase: showcase({ isPublished: true, reviewStatus: 'VERIFIED' }) }, 'Turn on your public profile in Settings to show it on Explore'],
    ['verified but stopped', { showcase: showcase({ isPublished: true, reviewStatus: 'VERIFIED' }), user: user({ publicProfileAt: new Date() }), project: project({ stoppedAt: new Date() }) }, 'The site is stopped, so it is hidden from Explore'],
  ])('explains why an entry %s is not listed', async (_label, opts, listedReason) => {
    expect(await setup(opts).service.status('p1', 'learner')).toMatchObject({ listed: false, listedReason });
  });

  it('hides projects the user does not own', async () => {
    await expect(setup().service.status('p1', 'someone-else')).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('HubService.withdraw', () => {
  it('moves a submission back to draft', async () => {
    const { service, showcases } = setup();
    await service.withdraw('p1', 'learner');
    expect(showcases.setReview).toHaveBeenCalledWith('p1', ['SUBMITTED'], { reviewStatus: 'DRAFT' });
  });
});

describe('HubService.decide', () => {
  const all = [...HUB_CHECK_KEYS];

  it('verifies with all four checks and records the reviewer', async () => {
    const { service, showcases, auditLog } = setup();
    await service.decide('c1', 'p1', 'mentor', { decision: 'verify', checks: all });
    expect(showcases.setReview).toHaveBeenCalledWith('p1', ['SUBMITTED'], expect.objectContaining({
      reviewStatus: 'VERIFIED', reviewerId: 'mentor', reviewChecks: all, verifiedAt: expect.any(Date),
    }));
    expect(auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ action: 'HUB_VERIFIED', userId: 'mentor' }));
  });

  it('refuses to verify with a check missing', async () => {
    const { service, showcases } = setup();
    await expect(service.decide('c1', 'p1', 'mentor', { decision: 'verify', checks: all.slice(1) })).rejects.toMatchObject({ statusCode: 400 });
    expect(showcases.setReview).not.toHaveBeenCalled();
  });

  it('requests changes with the note', async () => {
    const { service, showcases } = setup();
    await service.decide('c1', 'p1', 'mentor', { decision: 'changes', checks: ['live'], note: 'Add meta descriptions' });
    expect(showcases.setReview).toHaveBeenCalledWith('p1', ['SUBMITTED'], expect.objectContaining({
      reviewStatus: 'CHANGES_REQUESTED', reviewNote: 'Add meta descriptions', reviewChecks: ['live'],
    }));
  });

  it.each([
    ['someone who is not an active mentor', { mentor: false }, 'mentor'],
    ['the owner', {}, 'learner'],
    ['a project from another batch', { project: project({ cohortId: 'c2' }) }, 'mentor'],
    ['a missing project', { project: null }, 'mentor'],
  ])('answers %s with 404', async (_label, opts, actor) => {
    const { service, showcases } = setup(opts);
    await expect(service.decide('c1', 'p1', actor, { decision: 'verify', checks: all })).rejects.toMatchObject({ statusCode: 404 });
    expect(showcases.setReview).not.toHaveBeenCalled();
  });

  it('refuses a project that is not waiting for review', async () => {
    await expect(setup({ moved: false }).service.decide('c1', 'p1', 'mentor', { decision: 'verify', checks: all })).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe('HubService.removeBadge', () => {
  it('takes a verified project back to draft and audits it', async () => {
    const { service, showcases, auditLog } = setup();
    await service.removeBadge('p1', 'admin');
    expect(showcases.setReview).toHaveBeenCalledWith('p1', ['VERIFIED'], { reviewStatus: 'DRAFT', verifiedAt: null, reviewChecks: [], reviewNote: null });
    expect(auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ action: 'HUB_BADGE_REMOVED', userId: 'admin' }));
  });

  it('refuses an entry that is not verified', async () => {
    await expect(setup({ moved: false }).service.removeBadge('p1', 'admin')).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe('HubService.reviewView', () => {
  const row = (id: string, status: string | null, submittedAt?: Date) => ({
    id, name: id, user: { id: `owner-${id}`, name: null, email: `${id}@entri.me` },
    showcase: status ? { reviewStatus: status, submittedAt: submittedAt ?? null } : null,
  });

  it('lists the queue oldest first and lets an active mentor decide', async () => {
    const rows = [row('p1', 'SUBMITTED', new Date(2)), row('p2', 'SUBMITTED', new Date(1)), row('p3', 'VERIFIED')];
    const view = await setup({ rows }).service.reviewView('c1', 'p1', { userId: 'mentor', role: 'USER' });
    expect(view.queue.map((q) => q.id)).toEqual(['p2', 'p1']);
    expect(view.canReview).toBe(true);
  });

  it('lets an admin look but not decide, and hides projects of other batches', async () => {
    const { service } = setup({ rows: [row('p1', 'SUBMITTED')], mentor: false });
    expect((await service.reviewView('c1', 'p1', { userId: 'admin', role: 'CONTRIBUTOR' })).canReview).toBe(false);
    await expect(service.reviewView('c1', 'other', { userId: 'admin', role: 'CONTRIBUTOR' })).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('HubService.updateProfile', () => {
  it('stamps a consent when given and keeps the first date when given again', async () => {
    const first = new Date('2026-01-01');
    const { service, users } = setup({ user: user({ handle: 'anjali', publicProfileAt: first }) });
    await service.updateProfile('learner', { publicProfile: true, showCourse: true });
    expect(users.updateProfile).toHaveBeenCalledWith('learner', { publicProfileAt: first, showCourseAt: expect.any(Date) });
  });

  it('clears a consent when turned off', async () => {
    const { service, users } = setup({ user: user({ handle: 'anjali', publicProfileAt: new Date() }) });
    await service.updateProfile('learner', { publicProfile: false });
    expect(users.updateProfile).toHaveBeenCalledWith('learner', { publicProfileAt: null });
  });

  it('needs a portfolio address to go public, and refuses clearing it while public', async () => {
    await expect(setup().service.updateProfile('learner', { publicProfile: true })).rejects.toMatchObject({ statusCode: 400 });
    const pub = setup({ user: user({ handle: 'anjali', publicProfileAt: new Date() }) });
    await expect(pub.service.updateProfile('learner', { handle: null })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('reports whether the user mentors a batch', async () => {
    const { service } = setup({ memberships: [{ cohortId: 'c1', role: 'MENTOR' }] });
    expect((await service.getProfile('learner')).isMentor).toBe(true);
  });
});
