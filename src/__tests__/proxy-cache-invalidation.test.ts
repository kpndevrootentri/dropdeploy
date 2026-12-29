import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

jest.mock('@/lib/docker-ops', () => ({ dockerOps: {}, containerNameFor: (slug: string) => `dropdeploy-${slug}` }));
jest.mock('@/services/deployment', () => ({ deploymentService: {} }));
// The real module reads env config on import; only its bcrypt cost is needed here.
jest.mock('@/services/auth/auth.service', () => ({ SALT_ROUNDS: 4 }));
jest.mock('@/services/notification', () => ({ notificationService: { deploymentFinished: async () => undefined } }));
const mockTx = { $executeRaw: jest.fn(), user: { count: jest.fn(async () => 1), findUnique: jest.fn(async () => ({ role: 'USER' })) } };
jest.mock('@/lib/prisma', () => ({ prisma: { $transaction: (fn: (tx: typeof mockTx) => unknown) => fn(mockTx) } }));
const mockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-cache-'));
jest.mock('@/lib/config', () => ({ getConfig: () => ({ STATIC_SERVE_DIR: mockDir, UPLOADS_DIR: mockDir, BASE_DOMAIN: 'app.test' }) }));

import { AdminService } from '@/services/admin/admin.service';
import { CohortService } from '@/services/cohort/cohort.service';
import { PlatformSettingsService, DEFAULT_PLATFORM_SETTINGS } from '@/services/platform-settings/platform-settings.service';
import { ProjectAccessService } from '@/services/project-access/project-access.service';
import { ProjectService } from '@/services/project/project.service';
import { UploadDeployService } from '@/services/upload/upload.deploy.service';
import { InviteService } from '@/services/invite/invite.service';
import { cachedSiteRoute, clearProxyCache } from '@/lib/proxy-cache';

const project = { id: 'p1', slug: 'shop', name: 'Shop', userId: 'owner', type: 'NODEJS', cohortId: 'c1' };
const batch = { id: 'c1', name: 'Batch', startsAt: new Date(0), endsAt: new Date(1), archivedAt: null };

const users = { findById: async (id: string) => ({ id, email: `${id}@x.test`, role: 'USER' }) };

const admin = () => new AdminService(
  {
    ...users, setSuspended: async () => ({}), updateRole: async () => ({}), delete: async () => undefined,
    revokeSessions: async () => undefined, setPassword: async () => ({}),
  } as never,
  { findById: async () => project, findByUserId: async () => [], setStoppedAt: async () => undefined, delete: async () => undefined, transferOwner: async () => project } as never,
  { containerInfo: async () => null, restartContainer: async () => undefined, removeProjectResources: async () => undefined } as never,
  { findBuildingDeployment: async () => null, findQueuedDeploymentForProject: async () => null } as never,
  { create: async () => ({}) } as never,
);

const cohorts = (member: object | null = null) => new CohortService(
  {
    findById: async (id: string) => ({ ...batch, id }), update: async () => batch, findMember: async () => member,
    upsertMember: async () => ({}), endMember: async () => undefined, addProject: async () => true,
    removeProject: async () => true, moveProject: async () => true,
    listActiveMemberships: async () => [{ role: 'STUDENT', cohortId: 'c1', cohort: batch }],
  } as never,
  { ...users, findByEmail: async () => ({ id: 'm1', email: 'm@x.test', mustResetPassword: false, suspendedAt: null, emailVerifiedAt: new Date() }) } as never,
  { findById: async () => ({ ...project, cohortId: null }) } as never,
  {} as never,
  { create: async () => ({}) } as never,
  { get: async () => ({ ...DEFAULT_PLATFORM_SETTINGS, cohortsEnabled: true }) },
);

const access = () => new ProjectAccessService(
  { addDomain: async () => ({}), listByProject: async () => [{}], findById: async () => ({ projectId: 'p1' }), delete: async () => undefined } as never,
  {} as never,
  { findById: async () => project } as never,
  { canMentorView: async () => false },
);

const projects = () => new ProjectService(
  { findById: async () => project, update: async () => project, delete: async () => undefined } as never,
  { removeProjectResources: async () => undefined } as never,
  {} as never,
  { cohortForNewProject: async () => null },
);

const uploads = () => new UploadDeployService(
  {
    create: async () => ({ id: 'd1' }), update: async () => ({ id: 'd1' }),
    clearSubdomainForOtherDeployments: async () => undefined, findByProjectId: async () => [],
  } as never,
  { findStopState: async () => null },
);

describe('changes that clear the proxy cache', () => {
  beforeEach(() => clearProxyCache());

  it.each<[string, () => Promise<unknown>]>([
    ['an admin stop', () => admin().stopContainer('p1', 'a1')],
    ['an admin restart', () => admin().restartContainer('p1', 'a1')],
    ['a suspension', () => admin().setUserSuspended('owner', true, 'a1')],
    ['a reinstatement', () => admin().setUserSuspended('owner', false, 'a1')],
    ['a role change', () => admin().changeUserRole('owner', 'CONTRIBUTOR', 'a1')],
    ['an admin project delete', () => admin().deleteProject('p1', 'a1')],
    ['an ownership transfer', () => admin().transferOwnership('p1', 'new-owner', 'a1')],
    ['signing a user out everywhere', () => admin().signOutEverywhere('owner', 'a1')],
    ['an admin password reset', () => admin().resetUserPassword('owner', 'new-password', 'a1')],
    ['setting a password from an invite or reset link', () => new InviteService(
      { isLive: async () => true, consume: async () => 'owner' } as never,
      { setPassword: async () => ({}) } as never,
    ).accept('link-token', 'new-password')],
    ['a project settings save (the private flag)', () => projects().update('p1', 'owner', { isPrivate: false })],
    ['an owner project delete', () => projects().delete('p1', 'owner')],
    ['granting access', () => access().grant('p1', 'owner', { domain: 'x.test' })],
    ['revoking access', () => access().revoke('p1', 'owner', 'a-1')],
    ['archiving a batch', () => cohorts().update('c1', { archived: true }, 'a1')],
    ['adding a mentor', () => cohorts().addMentor('c1', 'm@x.test', 'a1')],
    ['ending a membership', () => cohorts({ role: 'MENTOR', endedAt: null }).endMembership('c1', 'm1', 'a1')],
    ['adding a project to a batch', () => cohorts().addProject('p1', 'owner', 'c1')],
    ['removing a project from a batch', () => cohorts().removeProject('c1', 'p1', 'a1')],
    ['moving a project to another batch', () => new CohortService(
      {
        findById: async (id: string) => ({ ...batch, id }), findMember: async () => ({ role: 'STUDENT', endedAt: null }),
        moveProject: async () => true,
      } as never,
      users as never,
      { findById: async () => project } as never,
      {} as never,
      { create: async () => ({}) } as never,
    ).moveProject('c1', 'p1', 'c2', 'a1')],
    ['saving platform settings (the batches switch)', () =>
      new PlatformSettingsService({ upsert: async () => null } as never).update({ cohortsEnabled: false } as never)],
    ['an upload going live', () => uploads().deploy(Buffer.from('<p>hi</p>'), 'html', project as never)],
  ])('%s', async (_, change) => {
    await cachedSiteRoute('shop', async () => null);
    await change();
    const load = jest.fn(async () => null);
    await cachedSiteRoute('shop', load);
    expect(load).toHaveBeenCalledTimes(1);
  });
});

afterAll(() => fs.rmSync(mockDir, { recursive: true, force: true }));
