// Non-admin routes send deployments without their host port, except in local development.
const mockEnv: { NODE_ENV?: string; NEXT_PUBLIC_APP_URL?: string } = {};
jest.mock('@/lib/config', () => {
  const actual = jest.requireActual('@/lib/config');
  return { ...actual, getConfig: () => ({ ...actual.getConfig(), ...mockEnv }) };
});
const mockSession = { userId: 'u1', role: 'STUDENT' };
jest.mock('@/lib/get-session', () => ({ getSession: async () => mockSession }));

const dep = (id: string) => ({ id, status: 'DEPLOYED', containerPort: 4001, createdAt: new Date('2026-12-01T00:00:00Z') });
const mockProject = () => ({ id: 'p1', webhookSecretEnc: 'secret', deployments: [dep('d2')], liveDeployment: dep('d1') });
jest.mock('@/services/project', () => ({
  projectService: {
    listByUser: async () => [mockProject(), { ...mockProject(), id: 'p2', liveDeployment: null }],
    getByIdWithDeployments: async () => mockProject(),
    getById: async () => mockProject(),
  },
}));
jest.mock('@/repositories/user.repository', () => ({ userRepository: { findById: async () => ({ projectQuota: 5 }) } }));
jest.mock('@/services/deployment', () => ({ deploymentService: { previousDeployedCommit: async () => null } }));
jest.mock('@/repositories/deployment.repository', () => ({
  deploymentRepository: { findByProjectId: async () => [dep('d2'), dep('d1')], countByProjectId: async () => 2 },
}));
jest.mock('@/services/cohort', () => ({
  cohortService: { listProjects: async () => [mockProject()], listDeployments: async () => [dep('d2')] },
}));
jest.mock('@/services/webhook', () => ({ webhookService: {} }));
jest.mock('@/repositories/audit-log.repository', () => ({ auditLogRepository: {} }));

import { NextRequest } from 'next/server';
import { GET as listProjects } from '@/app/api/projects/route';
import { GET as getProject } from '@/app/api/projects/[id]/route';
import { GET as listDeployments } from '@/app/api/projects/[id]/deployments/route';
import { GET as listBatchProjects } from '@/app/api/cohorts/[cohortId]/projects/route';
import { GET as listBatchDeployments } from '@/app/api/cohorts/[cohortId]/projects/[projectId]/deployments/route';
import { GET as adminDeployments } from '@/app/api/admin/projects/[projectId]/deployments/route';
import { getProjectUrl } from '@/components/ui/framework-logo';

const req = (path: string): NextRequest => new NextRequest(`http://localhost:3001${path}`);
const data = async (res: Promise<Response>) => (await (await res).json()).data;
const ctx = { params: Promise.resolve({ id: 'p1', cohortId: 'c1', projectId: 'p1' }) };

describe.each([
  ['a production base domain', { NODE_ENV: 'production', NEXT_PUBLIC_APP_URL: 'https://app.test' }, null],
  ['production, even with a localhost app URL', { NODE_ENV: 'production', NEXT_PUBLIC_APP_URL: 'http://localhost:3001' }, null],
  ['no app URL', { NODE_ENV: 'development', NEXT_PUBLIC_APP_URL: undefined }, null],
  ['localhost dev', { NODE_ENV: 'development', NEXT_PUBLIC_APP_URL: 'http://localhost:3001' }, 4001],
])('under %s', (_label, env, port) => {
  beforeEach(() => {
    Object.assign(mockEnv, env);
    mockSession.role = 'STUDENT';
  });

  it('GET /api/projects on every deployment and the live one', async () => {
    const [p1, p2] = await data(listProjects(req('/api/projects')));
    expect(p1.deployments[0].containerPort).toBe(port);
    expect(p1.liveDeployment.containerPort).toBe(port);
    expect(p2.liveDeployment).toBeNull();
    expect(p1).not.toHaveProperty('webhookSecretEnc');
  });

  it('GET /api/projects/:id', async () => {
    const project = await data(getProject(req('/api/projects/p1'), ctx));
    expect(project.deployments[0].containerPort).toBe(port);
    expect(project.liveDeployment.containerPort).toBe(port);
    expect(project).not.toHaveProperty('webhookSecretEnc');
  });

  it('GET /api/projects/:id/deployments', async () => {
    const { deployments } = await data(listDeployments(req('/api/projects/p1/deployments'), ctx));
    expect(deployments.map((d: { containerPort: number | null }) => d.containerPort)).toEqual([port, port]);
  });

  it('GET /api/cohorts/:cohortId/projects (mentors)', async () => {
    mockSession.role = 'MENTOR';
    const [project] = await data(listBatchProjects(req('/api/cohorts/c1/projects'), ctx));
    expect(project.deployments[0].containerPort).toBe(port);
    expect(project.liveDeployment.containerPort).toBe(port);
  });

  it('GET /api/cohorts/:cohortId/projects/:projectId/deployments (mentors)', async () => {
    mockSession.role = 'MENTOR';
    const [deployment] = await data(listBatchDeployments(req('/api/cohorts/c1/projects/p1/deployments'), ctx));
    expect(deployment.containerPort).toBe(port);
  });

  it('the admin deployments route keeps the port', async () => {
    mockSession.role = 'CONTRIBUTOR';
    const deployments = await data(adminDeployments(req('/api/admin/projects/p1/deployments'), ctx));
    expect(deployments[0].containerPort).toBe(4001);
  });
});

// The browser must not expect a port the server cleared: a local production build gets the subdomain link.
describe('getProjectUrl with a localhost app URL', () => {
  const saved = { ...process.env };
  afterEach(() => { process.env = { ...saved }; });

  it.each([
    ['development', 'http://localhost:4001'],
    ['production', 'https://shop.app.test'],
  ] as const)('under NODE_ENV=%s links to %s', (nodeEnv, url) => {
    process.env = { ...saved, NODE_ENV: nodeEnv, NEXT_PUBLIC_APP_URL: 'http://localhost:3001' };
    expect(getProjectUrl('shop', 4001)).toBe(url);
  });
});
