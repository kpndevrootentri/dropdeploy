/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { getProjectUrl } from '@/components/ui/framework-logo';

let mockTab: string | null = null;
jest.mock('next/navigation', () => ({
  useParams: () => ({ id: 'p1' }),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
  useSearchParams: () => new URLSearchParams(mockTab ? `tab=${mockTab}` : ''),
}));
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }));
jest.mock('@/components/features/terminal', () => ({ ProjectTerminal: () => <div>Terminal session</div> }));

import ProjectDetailPage from '@/app/(dashboard)/projects/[id]/page';

const deployment = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id, status, subdomain: null, containerPort: null, buildStep: null, failureReason: null, commitHash: null,
  startedAt: null, completedAt: null, createdAt: '2026-11-30T10:00:00.000Z', imageTag: null, rollbackOfId: null, ...extra,
});
const live = deployment('d1', 'DEPLOYED', { subdomain: 'shop', containerPort: 4001, createdAt: '2026-11-29T10:00:00.000Z' });
const FAILED_NOTICE = 'Latest deploy failed. Your previous version is still live.';

function serve(deployments: ReturnType<typeof deployment>[], liveDeployment: ReturnType<typeof deployment> | null, stoppedAt: string | null = null): void {
  const project = {
    stoppedAt,
    id: 'p1', name: 'shop', cohortId: null, slug: 'shop', description: null, source: 'GITHUB', type: 'NODEJS',
    githubUrl: null, branch: 'main', isPrivate: false, useStaticHosting: false, autoDeploy: false,
    createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-30T10:00:00.000Z', deployments, liveDeployment,
  };
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ success: true, data: project }) })) as unknown as typeof fetch;
}

beforeEach(() => {
  mockTab = null;
});

describe('project page live state', () => {
  it('keeps the live URL after a failed deploy, says so, and calls the site Live', async () => {
    serve([deployment('d2', 'FAILED'), live], live);
    render(<ProjectDetailPage />);
    expect(await screen.findByText(FAILED_NOTICE)).toBeTruthy();
    expect(screen.getByText(getProjectUrl('shop', 4001))).toBeTruthy();
    expect(screen.getByText('Live')).toBeTruthy();
    expect(screen.queryByText('Inactive')).toBeNull();
  });

  it('finds the live deployment even when it is older than the listed ones', async () => {
    serve([1, 2, 3, 4, 5].map((n) => deployment(`f${n}`, 'FAILED')), live);
    render(<ProjectDetailPage />);
    expect(await screen.findByText(FAILED_NOTICE)).toBeTruthy();
    expect(screen.getByText(getProjectUrl('shop', 4001))).toBeTruthy();
  });

  it('says a cancelled deploy left the previous version live', async () => {
    serve([deployment('d2', 'CANCELLED'), live], live);
    render(<ProjectDetailPage />);
    expect(await screen.findByText('Latest deploy was cancelled. Your previous version is still live.')).toBeTruthy();
  });

  it('is Inactive with no URL when the only deploy failed', async () => {
    serve([deployment('d1', 'FAILED')], null);
    render(<ProjectDetailPage />);
    expect(await screen.findByText('Inactive')).toBeTruthy();
    expect(screen.queryByText(getProjectUrl('shop', 4001))).toBeNull();
    expect(screen.queryByText(FAILED_NOTICE)).toBeNull();
  });

  it('shows no notice when the site is stopped, since nothing is served', async () => {
    serve([deployment('d2', 'FAILED'), live], live, '2026-11-30T11:00:00.000Z');
    render(<ProjectDetailPage />);
    expect((await screen.findAllByText('Stopped')).length).toBeGreaterThan(0);
    expect(screen.queryByText(/previous version is still live/)).toBeNull();
  });

  it('shows no notice when the newest deploy is the live one', async () => {
    serve([live], live);
    render(<ProjectDetailPage />);
    expect(await screen.findByText('Live')).toBeTruthy();
    expect(screen.getByText(getProjectUrl('shop', 4001))).toBeTruthy();
    expect(screen.queryByText(/previous version is still live/)).toBeNull();
  });

  it('keeps the terminal while the previous version is live', async () => {
    mockTab = 'advanced';
    serve([deployment('d2', 'FAILED'), live], live);
    render(<ProjectDetailPage />);
    expect(await screen.findByText('Terminal session')).toBeTruthy();
  });

  it('lists no host Docker commands and no host port on Advanced', async () => {
    mockTab = 'advanced';
    serve([live], live);
    render(<ProjectDetailPage />);
    expect(await screen.findByText('Terminal session')).toBeTruthy();
    expect(screen.queryByText('Docker Commands')).toBeNull();
    expect(screen.queryByText(/docker (exec|restart|stop)/)).toBeNull();
    expect(screen.queryByText('Host Port')).toBeNull();
    expect(screen.queryByText('Container Details')).toBeNull();
    expect(screen.queryByText(/dropdeploy\/shop/)).toBeNull();
    expect(screen.queryByText('4001')).toBeNull();
  });

  it('shows no port in Project Details', async () => {
    serve([live], live);
    render(<ProjectDetailPage />);
    expect(await screen.findByText('Live')).toBeTruthy();
    expect(screen.queryByText('Port')).toBeNull();
    expect(screen.queryByText('4001')).toBeNull();
  });

  it('has no terminal when nothing is live', async () => {
    mockTab = 'advanced';
    serve([deployment('d1', 'FAILED')], null);
    render(<ProjectDetailPage />);
    expect(await screen.findByText('No Deployment')).toBeTruthy();
    expect(screen.queryByText('Terminal session')).toBeNull();
  });
});
