import { planRedeployAll, unbuildableReason, type RedeployCandidate } from '@/services/admin/redeploy-plan';

function project(overrides: Partial<RedeployCandidate>): RedeployCandidate {
  return {
    id: 'p',
    name: 'site',
    slug: 'site',
    type: 'NEXTJS',
    source: 'GITHUB',
    githubUrl: 'https://github.com/acme/site',
    userId: 'u1',
    ownerEmail: 'dev@entri.me',
    live: true,
    stoppedAt: null,
    ownerSuspendedAt: null,
    ...overrides,
  };
}

describe('planRedeployAll', () => {
  const projects = [
    project({ id: 'ok' }),
    // Its newest deploy failed, but an older one is still live.
    project({ id: 'failed-last-time' }),
    project({ id: 'upload', source: 'UPLOAD', githubUrl: null }),
    project({ id: 'no-repo', githubUrl: null }),
    project({ id: 'never', live: false }),
    project({ id: 'busy' }),
    project({ id: 'gitlab-django', source: 'GITLAB', type: 'DJANGO' }),
    project({ id: 'stopped', stoppedAt: new Date('2026-11-01T00:00:00Z') }),
    // Stopping keeps the live deployment, so only stoppedAt says it is not serving.
    project({ id: 'stopped-then-failed', stoppedAt: new Date('2026-11-01T00:00:00Z') }),
    // An admin restarted the site, but the owner is still suspended.
    project({ id: 'owner-suspended', ownerSuspendedAt: new Date('2026-11-01T00:00:00Z') }),
  ];

  it('rebuilds deployed repository projects and says why it skips the rest', () => {
    const { eligible, skipped } = planRedeployAll(projects, new Set(['busy']), {});
    expect(eligible.map((p) => p.id)).toEqual(['ok', 'failed-last-time', 'gitlab-django']);
    expect(Object.fromEntries(skipped.map((s) => [s.project.id, s.reason]))).toEqual({
      upload: expect.stringMatching(/upload/i),
      'no-repo': 'No repository URL',
      never: 'Never went live',
      busy: 'A deploy is already queued or building',
      stopped: 'Stopped by an admin; restart it first',
      'stopped-then-failed': 'Stopped by an admin; restart it first',
      'owner-suspended': 'Owner suspended',
    });
  });

  it('limits a confirmed run to the previewed projects, still skipping any that became busy', () => {
    const { eligible, skipped } = planRedeployAll(projects, new Set(['busy']), { projectIds: ['ok', 'busy'] });
    expect(eligible.map((p) => p.id)).toEqual(['ok']);
    expect(skipped.map((s) => s.project.id)).toEqual(['busy']);
  });

  it('skips a previewed project that an admin stopped before the run was confirmed', () => {
    const { eligible, skipped } = planRedeployAll(projects, new Set(), { projectIds: ['ok', 'stopped'] });
    expect(eligible.map((p) => p.id)).toEqual(['ok']);
    expect(skipped).toEqual([{ project: expect.objectContaining({ id: 'stopped' }), reason: 'Stopped by an admin; restart it first' }]);
  });

  it('leaves projects outside the filters out of both lists', () => {
    const { eligible, skipped } = planRedeployAll(projects, new Set(), { source: 'GITLAB', type: 'DJANGO' });
    expect(eligible.map((p) => p.id)).toEqual(['gitlab-django']);
    expect(skipped).toEqual([]);
  });
});

describe('unbuildableReason', () => {
  it('redeploys a one-click site, which has no repository, from the shared image', () => {
    expect(unbuildableReason({ source: 'TEMPLATE', githubUrl: null })).toBeNull();
  });

  it('still skips uploads and git projects without a repository', () => {
    expect(unbuildableReason({ source: 'UPLOAD', githubUrl: null })).toMatch(/Upload/);
    expect(unbuildableReason({ source: 'GITHUB', githubUrl: null })).toBe('No repository URL');
  });
});
