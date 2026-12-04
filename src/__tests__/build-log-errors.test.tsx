/**
 * @jest-environment jsdom
 */
import { Suspense } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ProjectDetailPage from '@/app/(dashboard)/projects/[id]/page';
import BatchProjectsPage from '@/app/(dashboard)/dashboard/batches/[cohortId]/page';
import { DeploymentLogs } from '@/components/features/project/deployment-logs';
import { BUILD_POLL_MS } from '@/components/features/project/types';

jest.mock('next/navigation', () => ({
  useParams: () => ({ id: 'p1' }),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
  useSearchParams: () => new URLSearchParams('tab=deployments'),
}));
jest.mock('sonner', () => ({ toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }) }));
jest.mock('@/components/features/add-students-dialog', () => ({ AddStudentsDialog: () => null }));
const mockRequest = jest.fn();
jest.mock('@/lib/api-request', () => ({ apiRequest: (url: string) => mockRequest(url) }));

class FakeEventSource {
  static last: FakeEventSource;
  static count = 0;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { FakeEventSource.last = this; FakeEventSource.count++; }
  close(): void {}
}

const LOGS_URL = '/api/projects/p1/deployments/d1/logs';
const ERROR_TEXT = "Couldn't load the log.";
const STOPPED_TEXT = 'Live updates stopped. Refreshing every few seconds.';

const deploymentRow = (status: string) => ({
  id: 'd1', status, subdomain: null, containerPort: null, buildStep: null, failureReason: null, commitHash: null,
  startedAt: '2026-11-01T00:00:00.000Z', completedAt: null, createdAt: '2026-11-01T00:00:00.000Z', imageTag: null, rollbackOfId: null,
});

/** Serves the project with one deployment, and the log endpoint from `logs`, one response per call. */
function serve(status: string, logs: Array<{ ok: boolean; body: unknown }>): jest.Mock {
  const project = {
    id: 'p1', name: 'site', cohortId: null, slug: 'site', description: null, source: 'GITHUB', type: 'STATIC',
    githubUrl: 'https://github.com/o/r', branch: 'main', isPrivate: false, useStaticHosting: true, autoDeploy: false,
    createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', previousDeployedCommit: null, liveDeployment: null,
    deployments: [deploymentRow(status)],
  };
  const fetchMock = jest.fn(async (url: string) => {
    if (url === LOGS_URL) {
      const next = logs.shift()!;
      return { ok: next.ok, status: next.ok ? 200 : 500, json: async () => next.body };
    }
    return { ok: true, status: 200, json: async () => (url === '/api/projects/p1' ? { success: true, data: project } : { success: false }) };
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

const failed = { ok: false, body: { success: false, error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } } };
const stored = (buildLog: string, status = 'FAILED') => ({ ok: true, body: { success: true, data: { buildLog, status, commitHash: null, subdomain: null } } });
const logCalls = (fetchMock: jest.Mock): number => fetchMock.mock.calls.filter(([url]) => url === LOGS_URL).length;

beforeAll(() => {
  (global as unknown as { EventSource: unknown }).EventSource = FakeEventSource;
});

describe('project page build log', () => {
  it('shows an error instead of the empty state when the log fails to load, and Retry loads it again', async () => {
    const fetchMock = serve('FAILED', [failed, stored('npm run build\nError: boom\n')]);
    render(<ProjectDetailPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'View logs' }));

    expect((await screen.findByRole('alert')).textContent).toBe(ERROR_TEXT);
    expect(screen.queryByText(/No build log/)).toBeNull();
    expect(logCalls(fetchMock)).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'Retry loading the log' }));
    expect(await screen.findByText(/Error: boom/)).toBeTruthy();
    expect(screen.queryByText(ERROR_TEXT)).toBeNull();
    expect(logCalls(fetchMock)).toBe(2);
  });

  it('falls back to the stored log when the stream fails, saying live updates stopped, with Retry', async () => {
    const fetchMock = serve('BUILDING', [failed, stored('Cloning…\nInstalling…\n', 'BUILDING')]);
    render(<ProjectDetailPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'View logs' }));
    const opened = FakeEventSource.count;

    await act(async () => FakeEventSource.last.onerror?.());
    expect(await screen.findByText(ERROR_TEXT)).toBeTruthy();
    expect(screen.queryByText('No log output yet.')).toBeNull();
    expect(logCalls(fetchMock)).toBe(1);

    // Retry opens the stream again; its failure falls back to the stored log, which now loads.
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading the log' }));
    expect(FakeEventSource.count).toBe(opened + 1);
    await act(async () => FakeEventSource.last.onerror?.());
    expect(await screen.findByText(/Installing…/)).toBeTruthy();
    expect(screen.queryByText(ERROR_TEXT)).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe(STOPPED_TEXT);
    expect(screen.getByRole('button', { name: 'Retry loading the log' })).toBeTruthy();
    expect(logCalls(fetchMock)).toBe(2);
  });

  it('keeps streamed lines the stored log does not have yet', async () => {
    serve('BUILDING', [stored('step 1\n')]);
    render(<ProjectDetailPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'View logs' }));
    act(() => FakeEventSource.last.onmessage?.({ data: JSON.stringify({ type: 'existing', log: 'step 1\nstep 2\n' }) }));

    await act(async () => FakeEventSource.last.onerror?.());
    expect(screen.getByText(/step 2/)).toBeTruthy();
  });

  it('takes the stored log when it reaches further into the output, even as a shorter capped log', async () => {
    const capped = (cut: number, tail: string): string => `… ${cut} characters of earlier output truncated (log over 1 MB) …\n${tail}`;
    serve('BUILDING', [stored(capped(200, 'step 11\n'))]);
    render(<ProjectDetailPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'View logs' }));
    act(() => FakeEventSource.last.onmessage?.({ data: JSON.stringify({ type: 'existing', log: capped(100, 'step 9\nstep 10\n') }) }));

    await act(async () => FakeEventSource.last.onerror?.());
    expect(screen.getByText(/step 11/)).toBeTruthy();
  });
});

describe('build log refresh after the stream fails', () => {
  const running = (buildLog: string) => stored(buildLog, 'BUILDING');
  const tick = (times = 1) => act(async () => { await jest.advanceTimersByTimeAsync(BUILD_POLL_MS * times); });
  const shown = (): string | null | undefined => screen.getByRole('log').querySelector('pre')?.textContent;

  /** Opens a running build's log and fails its stream, so the stored log loads. */
  async function openAndFailStream(logs: Array<{ ok: boolean; body: unknown }>) {
    const fetchMock = serve('BUILDING', logs);
    const view = render(<DeploymentLogs deployment={deploymentRow('BUILDING')} projectId="p1" />);
    fireEvent.click(screen.getByRole('button', { name: 'View logs' }));
    await act(async () => FakeEventSource.last.onerror?.());
    return { fetchMock, ...view };
  }

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('reloads the stored log while the build runs, replacing what is shown, and stops when the build ends', async () => {
    const { fetchMock, rerender } = await openAndFailStream([running('step 1\n'), running('step 1\nstep 2\n'), stored('step 1\nstep 2\nDone\n')]);
    expect(shown()).toBe('step 1\n');
    expect(screen.getByRole('alert').textContent).toBe(STOPPED_TEXT);

    await tick();
    expect(shown()).toBe('step 1\nstep 2\n');
    expect(logCalls(fetchMock)).toBe(2);

    // The page's poll reports the build finished: the full log loads once and the reloads stop.
    await act(async () => rerender(<DeploymentLogs deployment={deploymentRow('FAILED')} projectId="p1" />));
    expect(shown()).toBe('step 1\nstep 2\nDone\n');
    expect(screen.queryByRole('alert')).toBeNull();
    await tick(3);
    expect(logCalls(fetchMock)).toBe(3);
  });

  it('stops reloading once the stored log says the build ended', async () => {
    const { fetchMock } = await openAndFailStream([running('step 1\n'), stored('step 1\nDone\n')]);
    await tick(3);
    expect(shown()).toBe('step 1\nDone\n');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(logCalls(fetchMock)).toBe(2);
  });

  it('stops reloading on unmount', async () => {
    const { fetchMock, unmount } = await openAndFailStream([running('step 1\n')]);
    unmount();
    await tick(3);
    expect(logCalls(fetchMock)).toBe(1);
  });

  it('stops reloading when the log is hidden', async () => {
    const { fetchMock } = await openAndFailStream([running('step 1\n')]);
    fireEvent.click(screen.getByRole('button', { name: 'Hide logs' }));
    await tick(3);
    expect(logCalls(fetchMock)).toBe(1);
  });

  it('skips the reload while the browser tab is hidden', async () => {
    const { fetchMock } = await openAndFailStream([running('step 1\n'), running('step 1\nstep 2\n')]);
    const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await tick(3);
    expect(logCalls(fetchMock)).toBe(1);
    hidden.mockRestore();
    await tick();
    expect(shown()).toBe('step 1\nstep 2\n');
  });

  it('shows the error with Retry when a reload fails, keeps the lines and keeps reloading', async () => {
    const { fetchMock } = await openAndFailStream([running('step 1\n'), failed, running('step 1\nstep 2\n')]);
    await tick();
    expect(screen.getByRole('alert').textContent).toBe(ERROR_TEXT);
    expect(shown()).toBe('step 1\n');

    // The next reload succeeds: the lines move on and the notice replaces the error.
    await tick();
    expect(shown()).toBe('step 1\nstep 2\n');
    expect(screen.getByRole('alert').textContent).toBe(STOPPED_TEXT);
    expect(logCalls(fetchMock)).toBe(3);

    // Retry opens the stream again instead of reloading.
    const opened = FakeEventSource.count;
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading the log' }));
    expect(FakeEventSource.count).toBe(opened + 1);
    await tick(3);
    expect(logCalls(fetchMock)).toBe(3);
  });

  it('keeps reloading when the first load after the stream fails also fails', async () => {
    const { fetchMock } = await openAndFailStream([failed, running('step 1\n')]);
    expect(screen.getByRole('alert').textContent).toBe(ERROR_TEXT);

    await tick();
    expect(shown()).toBe('step 1\n');
    expect(screen.getByRole('alert').textContent).toBe(STOPPED_TEXT);
    expect(logCalls(fetchMock)).toBe(2);
  });
});

describe('mentor build log dialog', () => {
  const ROWS = [
    { id: 'd1', status: 'FAILED', createdAt: '2026-11-01T00:00:00.000Z' },
    { id: 'd2', status: 'DEPLOYED', createdAt: '2026-10-31T00:00:00.000Z' },
  ];

  /** Serves a batch with one project and the deployments from `list` (ROWS, d1 FAILED and d2 DEPLOYED), and each log from `log`. */
  async function openDialog(log: (deploymentId: string) => Promise<unknown>, list = async (): Promise<unknown> => ROWS): Promise<void> {
    mockRequest.mockImplementation(async (url: string) => {
      if (url.endsWith('/log')) return log(url.split('/').at(-2)!);
      if (url.endsWith('/deployments')) return list();
      if (url.endsWith('/projects')) {
        return [{
          id: 'p1', name: 'portfolio', slug: 'portfolio', type: 'NODEJS', isPrivate: false, stoppedAt: null,
          user: { id: 's1', email: 'student@entri.me', name: null },
          deployments: [{ id: 'd1', status: 'FAILED', containerPort: null, createdAt: '2026-11-01T00:00:00.000Z', buildStep: null, failureReason: null }],
          liveDeployment: null,
        }];
      }
      return { cohort: { id: 'c1', name: 'FSD', program: 'Full Stack', startsAt: '2026-11-01T00:00:00.000Z', endsAt: '2027-01-01T00:00:00.000Z', archivedAt: null }, joinLink: null, students: [] };
    });
    await act(async () => {
      render(<Suspense><BatchProjectsPage params={Promise.resolve({ cohortId: 'c1' })} /></Suspense>);
    });
    fireEvent.click(await screen.findByRole('button', { name: /Build logs/ }));
  }

  it('shows the error with Retry instead of loading forever', async () => {
    let logFails = true;
    await openDialog(async (id) => {
      if (logFails) throw new Error('Something went wrong');
      return { id, status: 'FAILED', buildLog: 'Error: boom\n' };
    });

    expect((await screen.findByRole('alert')).textContent).toBe('Something went wrong');
    expect(screen.queryByText('Loading…')).toBeNull();

    logFails = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/Error: boom/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mockRequest).toHaveBeenLastCalledWith('/api/cohorts/c1/projects/p1/deployments/d1/log');
  });

  it('ignores a late reply for a deployment that is no longer picked', async () => {
    let failFirst: (e: Error) => void = () => {};
    await openDialog((id) => (id === 'd1'
      ? new Promise((_, reject) => { failFirst = reject; })
      : Promise.resolve({ id, status: 'DEPLOYED', buildLog: 'Deployed fine\n' })));

    fireEvent.click(await screen.findByRole('button', { name: /Deployed/ }));
    expect(await screen.findByText(/Deployed fine/)).toBeTruthy();
    await act(async () => failFirst(new Error('Something went wrong')));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/Deployed fine/)).toBeTruthy();
  });

  it('ignores a late reply to an earlier request for the same deployment', async () => {
    let failFirst: (e: Error) => void = () => {};
    let calls = 0;
    await openDialog((id) => (++calls === 1
      ? new Promise((_, reject) => { failFirst = reject; })
      : Promise.resolve({ id, status: 'FAILED', buildLog: 'Error: boom\n' })));

    // Picked again while the first request is still in flight.
    fireEvent.click(await screen.findByRole('button', { name: /Failed/ }));
    expect(await screen.findByText(/Error: boom/)).toBeTruthy();
    await act(async () => failFirst(new Error('Something went wrong')));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/Error: boom/)).toBeTruthy();
  });

  it('ignores a deployment list that comes back after the dialog was opened again', async () => {
    let failFirstList: (e: Error) => void = () => {};
    let lists = 0;
    await openDialog(
      async (id) => ({ id, status: 'FAILED', buildLog: 'Error: boom\n' }),
      () => (++lists === 1 ? new Promise((_, reject) => { failFirstList = reject; }) : Promise.resolve(ROWS)),
    );

    // Closed and opened again before the first list came back.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(await screen.findByRole('button', { name: /Build logs/ }));
    expect(await screen.findByText(/Error: boom/)).toBeTruthy();
    await act(async () => failFirstList(new Error('Something went wrong')));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/Error: boom/)).toBeTruthy();
  });
});
