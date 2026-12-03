/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import ProjectDetailPage from '@/app/(dashboard)/projects/[id]/page';

jest.mock('next/navigation', () => ({
  useParams: () => ({ id: 'p1' }),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock('sonner', () => ({ toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }) }));

class FakeEventSource {
  static last: FakeEventSource;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { FakeEventSource.last = this; }
  close(): void {}
}

const project = {
  id: 'p1', name: 'site', cohortId: null, slug: 'site', description: null, source: 'GITHUB', type: 'STATIC',
  githubUrl: 'https://github.com/o/r', branch: 'main', isPrivate: false, useStaticHosting: true, autoDeploy: false,
  createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', previousDeployedCommit: null,
  deployments: [{
    id: 'd1', status: 'BUILDING', subdomain: null, containerPort: null, buildStep: null, buildLog: null, commitHash: null,
    startedAt: '2026-11-01T00:00:00.000Z', completedAt: null, createdAt: '2026-11-01T00:00:00.000Z', imageTag: null, rollbackOfId: null,
  }],
};

beforeAll(() => {
  global.fetch = jest.fn(async (url: string) => ({
    ok: true,
    json: async () => (url === '/api/projects/p1' ? { success: true, data: project } : { success: false }),
  })) as unknown as typeof fetch;
  (global as unknown as { EventSource: unknown }).EventSource = FakeEventSource;
});

it('follows a streaming build log only while the reader is at the bottom of the log box', async () => {
  render(<ProjectDetailPage />);
  fireEvent.click((await screen.findAllByRole('button', { name: 'Deployments' }))[0]);
  const toggle = await screen.findByRole('button', { name: 'View logs' });
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');

  const log = screen.getByRole('log', { name: 'Build log' });
  expect(log.getAttribute('aria-live')).toBe('off'); // streamed output is not announced line by line
  let height = 0;
  Object.defineProperty(log, 'scrollHeight', { get: () => height });
  Object.defineProperty(log, 'clientHeight', { get: () => 100 });
  const send = (text: string, newHeight: number): void => {
    height = newHeight;
    act(() => FakeEventSource.last.onmessage?.({ data: JSON.stringify({ type: 'line', text }) }));
  };

  send('step 1\n', 500);
  expect(log.scrollTop).toBe(500);

  log.scrollTop = 0; // the reader scrolls up to read earlier output
  fireEvent.scroll(log);
  send('step 2\n', 900);
  expect(log.scrollTop).toBe(0);

  log.scrollTop = 800; // back at the bottom
  fireEvent.scroll(log);
  send('step 3\n', 1200);
  expect(log.scrollTop).toBe(1200);
});
