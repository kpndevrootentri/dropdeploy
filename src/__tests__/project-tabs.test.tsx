/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { DomainView } from '@/types/domain.types';

jest.mock('next/navigation', () => ({
  useParams: () => ({ id: 'p1' }),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }));
jest.mock('@/components/features/terminal', () => ({ ProjectTerminal: () => <div>Terminal session</div> }));

import ProjectDetailPage from '@/app/(dashboard)/projects/[id]/page';
import { DomainsPanel } from '@/components/features/domains-panel';
import { PublishPanel } from '@/components/features/publish-panel';

const project = {
  id: 'p1', name: 'shop', cohortId: null, slug: 'shop', description: null, source: 'GITHUB', type: 'NODEJS',
  githubUrl: null, branch: 'main', isPrivate: false, useStaticHosting: false, autoDeploy: false, stoppedAt: null,
  createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-30T10:00:00.000Z', deployments: [], liveDeployment: null,
};

const queued = {
  id: 'd1', status: 'QUEUED', subdomain: null, containerPort: null, buildStep: null, failureReason: null, commitHash: null,
  startedAt: null, completedAt: null, createdAt: '2026-11-30T10:05:00.000Z', imageTag: null, rollbackOfId: null,
};

let deployments: unknown[];
function body(url: string): unknown {
  if (url === '/api/projects/p1/deploy') deployments = [queued];
  if (url === '/api/projects/p1/deployments/d1/retry') deployments = [queued];
  if (url === '/api/projects/p1') return { success: true, data: { ...project, deployments } };
  // Analytics needs a full payload to render; its error card is enough to count loads.
  if (url === '/api/projects/p1/analytics?days=7') return { success: false };
  if (url === '/api/projects/p1/showcase') return { success: true, data: null };
  return { success: true, data: [] };
}

let fetchMock: jest.Mock;
beforeEach(() => {
  deployments = [];
  fetchMock = jest.fn(async (url: string) => {
    const json = body(url);
    return { ok: true, status: 200, json: async () => json };
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

const nav = (): HTMLElement => screen.getByRole('navigation', { name: 'Project sections' });
const tabButton = (name: string): HTMLElement => within(nav()).getByRole('button', { name });
const calls = (url: string): number => fetchMock.mock.calls.filter(([u]) => u === url).length;
// Environment reloads its list each time it is shown again; let that land inside act before the test ends.
const settle = (): Promise<void> => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

async function open(url: string): Promise<void> {
  window.history.replaceState(null, '', url);
  render(<ProjectDetailPage />);
  await screen.findByRole('navigation', { name: 'Project sections' });
}

describe('project page tabs', () => {
  it('writes the selected tab to the URL in place, keeping other params, and Overview drops it', async () => {
    await open('/projects/p1?from=dash');
    const entries = window.history.length;

    fireEvent.click(tabButton('Advanced'));
    expect(window.location.search).toBe('?from=dash&tab=advanced');
    expect(tabButton('Advanced').getAttribute('aria-current')).toBe('page');

    fireEvent.click(tabButton('Overview'));
    expect(window.location.search).toBe('?from=dash');
    expect(window.history.length).toBe(entries);
  });

  it('opens the panel named by ?tab= on load', async () => {
    await open('/projects/p1?tab=env');
    expect(await screen.findByText('Environment Variables')).toBeTruthy();
    expect(tabButton('Environment').getAttribute('aria-current')).toBe('page');
    expect(screen.queryByText('Project Details')).toBeNull();
  });

  it('falls back to Overview for an unknown ?tab=', async () => {
    await open('/projects/p1?tab=bogus');
    expect(screen.getByText('Project Details')).toBeTruthy();
    expect(tabButton('Overview').getAttribute('aria-current')).toBe('page');
  });

  it('keeps a visited panel mounted, so typed input survives a switch, and reloads its list on return', async () => {
    await open('/projects/p1');
    fireEvent.click(tabButton('Environment'));
    fireEvent.click(await screen.findByRole('button', { name: 'Add variable' }));
    fireEvent.change(screen.getByLabelText('Key'), { target: { value: 'API_KEY' } });

    fireEvent.click(tabButton('Domains'));
    expect(await screen.findByText('No custom domain yet')).toBeTruthy();
    expect(screen.getByLabelText('Key').closest('[hidden]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Add variable' })).toBeNull();

    fireEvent.click(tabButton('Environment'));
    const key = screen.getByLabelText('Key') as HTMLInputElement;
    expect(key.value).toBe('API_KEY');
    expect(key.closest('[hidden]')).toBeNull();
    expect(calls('/api/projects/p1/env-vars')).toBe(2);
    await settle();
  });

  async function saveVariable(): Promise<void> {
    await open('/projects/p1?tab=env');
    fireEvent.click(await screen.findByRole('button', { name: 'Add variable' }));
    fireEvent.change(screen.getByLabelText('Key'), { target: { value: 'API_KEY' } });
    fireEvent.change(screen.getByLabelText('Value'), { target: { value: 'secret' } });
    fireEvent.submit(screen.getByLabelText('Key').closest('form')!);
    expect(await screen.findByText('Saved. Redeploy to apply.')).toBeTruthy();
  }

  it('redeploying from Environment opens Deployments, and the saved note does not come back', async () => {
    await saveVariable();
    fireEvent.click(screen.getByRole('button', { name: 'Redeploy' }));
    expect(window.location.search).toBe('?tab=deployments');
    expect((await screen.findAllByText('Deployment started.')).length).toBeGreaterThan(0);
    // The Deployments button says Redeploy once the refreshed project lists the queued build.
    await screen.findByRole('button', { name: 'Redeploy' });

    fireEvent.click(tabButton('Environment'));
    expect(screen.getByRole('button', { name: 'Add variable' })).toBeTruthy();
    expect(screen.queryByText('Saved. Redeploy to apply.')).toBeNull();
    await settle();
  });

  it('a deploy started from the Deployments tab also clears the saved note', async () => {
    await saveVariable();
    fireEvent.click(tabButton('Deployments'));
    fireEvent.click(await screen.findByRole('button', { name: 'Deploy' }));
    await screen.findByRole('button', { name: 'Redeploy' });

    fireEvent.click(tabButton('Environment'));
    expect(screen.getByRole('button', { name: 'Add variable' })).toBeTruthy();
    expect(screen.queryByText('Saved. Redeploy to apply.')).toBeNull();
    await settle();
  });

  it('retrying the failed build in place also clears the saved note', async () => {
    deployments = [{ ...queued, status: 'FAILED', completedAt: '2026-11-30T10:06:00.000Z' }];
    await saveVariable();
    fireEvent.click(tabButton('Deployments'));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull());

    fireEvent.click(tabButton('Environment'));
    expect(screen.queryByText('Saved. Redeploy to apply.')).toBeNull();
    await settle();
  });

  it('a build that started and finished between two polls also clears the saved note', async () => {
    await saveVariable();
    deployments = [{ ...queued, status: 'DEPLOYED' }];
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(screen.queryByText('Saved. Redeploy to apply.')).toBeNull());
  });

  it('unmounts the Deployments panel on switch', async () => {
    await open('/projects/p1?tab=deployments');
    expect(await screen.findByText('No deployments yet')).toBeTruthy();
    fireEvent.click(tabButton('Overview'));
    expect(screen.queryByText('No deployments yet')).toBeNull();
  });

  // These tabs load on first open, so their content arrives a tick after the click.
  it.each([
    ['Analytics', 'Failed to load analytics'],
    ['Environment', 'Environment Variables'],
    ['Domains', 'No custom domain yet'],
    ['Publish', 'Showcase Details'],
    ['Settings', 'General'],
    ['Advanced', 'No Deployment'],
  ])('opens the %s tab from Overview', async (tab, text) => {
    await open('/projects/p1');
    fireEvent.click(tabButton(tab));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getByText('Project Details').closest('[hidden]')).not.toBeNull();
    await settle();
  });

  it('reloads Analytics on every visit', async () => {
    await open('/projects/p1?tab=analytics');
    fireEvent.click(tabButton('Overview'));
    fireEvent.click(tabButton('Analytics'));
    expect(calls('/api/projects/p1/analytics?days=7')).toBe(2);
    expect(await screen.findByText('Failed to load analytics')).toBeTruthy();
  });
});

describe('PublishPanel kept mounted', () => {
  const props = { projectId: 'p1', projectName: 'shop', projectSlug: 'shop' };
  const liveUrl = (): HTMLInputElement => screen.getByLabelText('Live URL') as HTMLInputElement;

  it('keeps a typed draft when the live URL default changes after a deploy, and fills the empty Live URL', async () => {
    const { rerender } = render(<PublishPanel {...props} />);
    fireEvent.change(await screen.findByLabelText(/Short description/), { target: { value: 'A todo app' } });

    rerender(<PublishPanel {...props} defaultLiveUrl="https://shop.example.com" />);
    expect((screen.getByLabelText(/Short description/) as HTMLTextAreaElement).value).toBe('A todo app');
    expect(liveUrl().value).toBe('https://shop.example.com');
    expect(calls('/api/projects/p1/showcase')).toBe(1);
  });

  it('fills the Live URL from a default that changed while the form was loading', async () => {
    let land!: () => void;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => {
      land = () => resolve({ ok: true, json: async () => ({ success: true, data: null }) });
    }));
    const { rerender } = render(<PublishPanel {...props} />);
    rerender(<PublishPanel {...props} defaultLiveUrl="https://shop.example.com" />);
    await act(async () => land());
    expect((await screen.findByLabelText('Live URL') as HTMLInputElement).value).toBe('https://shop.example.com');
  });

  it.each([
    ['the request fails', () => Promise.reject(new Error('offline'))],
    ['the server errors', async () => ({ ok: false, json: async () => ({ success: false }) })],
  ])('shows an error instead of an empty form when %s', async (_, response) => {
    fetchMock.mockImplementationOnce(response);
    render(<PublishPanel {...props} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull();
  });

  it('keeps a Live URL the user typed when the default changes', async () => {
    const { rerender } = render(<PublishPanel {...props} />);
    await screen.findByLabelText(/Short description/);
    fireEvent.change(liveUrl(), { target: { value: 'https://mine.example.com' } });

    rerender(<PublishPanel {...props} defaultLiveUrl="https://shop.example.com" />);
    expect(liveUrl().value).toBe('https://mine.example.com');
  });
});

describe('DomainsPanel while hidden', () => {
  const settling: DomainView = {
    id: 'd1', hostname: 'app.example.com', status: 'PENDING_DNS', isPrimary: true, redirectToPrimary: false,
    isApex: false, verifiedAt: null, lastCheckedAt: null, lastError: null, createdAt: '2026-11-30T10:00:00.000Z',
    dnsRecords: [],
  };

  afterEach(() => jest.useRealTimers());

  it('pauses its poll while inactive, and refetches as soon as it is shown again', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    fetchMock.mockImplementation(async () => ({ ok: true, json: async () => ({ success: true, data: [settling] }) }));

    const { rerender } = render(<DomainsPanel projectId="p1" />);
    expect(await screen.findByText('app.example.com')).toBeTruthy();
    const loads = fetchMock.mock.calls.length;

    rerender(<DomainsPanel projectId="p1" active={false} />);
    // Neither the panel poll nor a card's relative-time clock keeps running.
    expect(jest.getTimerCount()).toBe(0);
    await act(async () => { jest.advanceTimersByTime(60_000); });
    expect(fetchMock.mock.calls.length).toBe(loads);

    await act(async () => { rerender(<DomainsPanel projectId="p1" active />); });
    expect(fetchMock.mock.calls.length).toBe(loads + 1);
    await act(async () => { jest.advanceTimersByTime(15_000); });
    expect(fetchMock.mock.calls.length).toBe(loads + 2);
  });
});
