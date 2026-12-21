/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { browser } from '@/lib/fetch-or-login';
import AdminOverviewPage from '@/app/(dashboard)/dashboard/admin/page';
import AdminSystemPage from '@/app/(dashboard)/dashboard/admin/system/page';
import AdminAuditPage from '@/app/(dashboard)/dashboard/admin/audit/page';
import AdminAnalyticsPage from '@/app/(dashboard)/dashboard/admin/analytics/page';
import { AnalyticsPanel } from '@/components/features/project/analytics-panel';
import { DeploymentsPanel } from '@/components/features/project/deployments-panel';
import { NotificationsPanel } from '@/components/features/notifications-panel';
import { DomainsPanel } from '@/components/features/domains-panel';
import { RepoPicker } from '@/components/features/repo-picker';
import { ApiTokensCard } from '@/components/settings/api-tokens-card';
import { usePaginatedList } from '@/hooks/use-paginated-list';
import { useTerminal } from '@/hooks/use-terminal';
import type { Deployment, ProjectDetail } from '@/components/features/project/types';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/dashboard',
}));

const LOGIN = '/login?from=%2Fdashboard';
const EXIT = '/api/auth/impersonation/exit';
const flush = () => new Promise((r) => setTimeout(r, 0));

let assign: jest.SpyInstance;
let fetchMock: jest.Mock;
beforeEach(() => {
  assign = jest.spyOn(browser, 'assign').mockImplementation(() => {});
  browser.leaving = undefined;
  window.history.pushState({}, '', '/dashboard');
  // The session has ended: every signed-in request is refused; only the sign-out answers.
  fetchMock = jest.fn(async (url: string) => ({
    status: url === EXIT ? 200 : 401,
    ok: url === EXIT,
    json: async () => ({ success: false, error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } }),
  }));
  global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(() => jest.restoreAllMocks());

/** The signed-in requests made, as "METHOD url". */
const requested = (): string[] =>
  fetchMock.mock.calls.filter(([url]) => url !== EXIT).map(([url, init]) => `${init?.method ?? 'GET'} ${url}`);

/** The request went to login instead of showing the API's message or a fallback. */
async function expectLogin(request: string): Promise<void> {
  await act(flush);
  expect(requested()).toEqual([request]);
  expect(assign).toHaveBeenCalledWith(LOGIN);
  expect(screen.queryByText('Not authenticated')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
}

it.each([
  ['the admin overview', () => render(<AdminOverviewPage />), 'GET /api/admin/stats'],
  ['the admin system page', () => render(<AdminSystemPage />), 'GET /api/admin/system'],
  ['the admin audit log', () => render(<AdminAuditPage />), 'GET /api/admin/audit'],
  ['the admin analytics', () => render(<AdminAnalyticsPage />), 'GET /api/admin/analytics?days=14'],
  ['project analytics', () => render(<AnalyticsPanel projectId="p1" />), 'GET /api/projects/p1/analytics?days=7'],
  ['notifications', () => render(<NotificationsPanel projectId="p1" />), 'GET /api/projects/p1/notifications'],
  ['custom domains', () => render(<DomainsPanel projectId="p1" />), 'GET /api/projects/p1/domains'],
  ['the repo picker', () => render(<RepoPicker provider="GITHUB" onSelect={jest.fn()} onBack={jest.fn()} />), 'GET /api/git-providers/github/repos?q=&page=1'],
  ['API tokens', () => render(<ApiTokensCard />), 'GET /api/tokens'],
  ['a paginated list', () => renderHook(() => usePaginatedList<string>('/api/list')), 'GET /api/list?page=1&pageSize=25&q='],
])('%s sends a 401 to login', async (_name, mount, request) => {
  mount();
  await expectLogin(request);
});

describe('DeploymentsPanel', () => {
  const deployment = (id: string): Deployment => ({
    id, status: 'DEPLOYED', subdomain: null, containerPort: null, buildStep: null, failureReason: null,
    commitHash: null, startedAt: null, completedAt: null, createdAt: '2026-11-01T00:00:00.000Z', imageTag: null, rollbackOfId: null,
  });
  const project = {
    id: 'p1', name: 'site', cohortId: null, slug: 'site', description: null, source: 'GITHUB', type: 'STATIC',
    githubUrl: null, branch: 'main', isPrivate: false, useStaticHosting: true, autoDeploy: false,
    createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', liveDeployment: null,
    deployments: ['d1', 'd2', 'd3', 'd4', 'd5'].map(deployment),
  } as ProjectDetail;
  const renderPanel = () => render(
    <DeploymentsPanel project={project} isInProgress={false} onRetried={jest.fn()} onDeploy={jest.fn()} deploying={false} deployMessage={null} deployError={null} />,
  );

  it('sends a 401 from Load more to login', async () => {
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await expectLogin('GET /api/projects/p1/deployments?skip=5&limit=5');
  });

  it('sends a 401 from a row action to login', async () => {
    renderPanel();
    fireEvent.click(screen.getAllByTitle('Redeploy from latest commit')[0]);
    await expectLogin('POST /api/projects/p1/deploy');
  });
});

it('the terminal sends a 401 to login instead of printing it', async () => {
  const { result } = renderHook(() => useTerminal('p1'));
  act(() => void result.current.execute('ls'));
  await expectLogin('POST /api/projects/p1/terminal');
  expect(result.current.history).toEqual([]);
});
