/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { CopyValue } from '@/components/ui/copy-value';
import { DragDropZone } from '@/components/features/drag-drop-zone';
import ProjectDetailPage from '@/app/(dashboard)/projects/[id]/page';

jest.mock('next/navigation', () => ({
  useParams: () => ({ id: 'p1' }),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock('sonner', () => ({ toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }) }));

describe('CopyValue', () => {
  it('announces "Copied" through a status region that is mounted before the copy', async () => {
    Object.assign(navigator, { clipboard: { writeText: jest.fn(async () => {}) } });
    render(<CopyValue label="URL" value="https://example.test/hook" />);

    const status = screen.getByRole('status');
    expect(status.textContent).toBe('');
    await act(async () => { fireEvent.click(screen.getByRole('button')); });
    expect(status.textContent).toBe('Copied');
    // The status sits outside the button, so the button's name stays the value.
    expect(screen.getByRole('button', { name: 'https://example.test/hook' })).toBeTruthy();
  });
});

describe('DragDropZone announcements', () => {
  class FakeXhr {
    static last: FakeXhr;
    upload: { onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
    withCredentials = false;
    status = 0;
    responseText = '';
    onload?: () => void;
    constructor() { FakeXhr.last = this; }
    open(): void {}
    send(): void {}
    abort(): void {}
  }

  beforeEach(() => {
    (global as unknown as { XMLHttpRequest: unknown }).XMLHttpRequest = FakeXhr;
  });

  function startUpload(): HTMLElement {
    const { container } = render(<DragDropZone uploadProjects={[]} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['<h1>hi</h1>'], 'my-site.html', { type: 'text/html' })] } });
    // The region is in the DOM, empty, before anything needs announcing.
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    return status;
  }

  it('reports progress, then success, through one status region that stays mounted', () => {
    const status = startUpload();
    expect(status.textContent).toBe('Uploading your files…');
    // The publish button keeps its visible label next to the spinner.
    expect(screen.getByRole('button', { name: 'Publishing…' })).toBeTruthy();

    act(() => { FakeXhr.last.upload.onprogress?.({ lengthComputable: true, loaded: 10, total: 10 }); });
    expect(status.textContent).toBe('Almost done — publishing…');

    FakeXhr.last.status = 201;
    FakeXhr.last.responseText = JSON.stringify({ data: { project: { id: 'p9' }, url: 'my-site.example.test' } });
    act(() => { FakeXhr.last.onload?.(); });
    expect(status.isConnected).toBe(true);
    expect(status.textContent).toContain('Published successfully!');
    expect(screen.getAllByRole('status')).toEqual([status]);
  });

  it('reports a failed upload as an alert', () => {
    startUpload();
    FakeXhr.last.status = 409;
    FakeXhr.last.responseText = JSON.stringify({ error: { message: 'That name is taken' } });
    act(() => { FakeXhr.last.onload?.(); });
    expect(screen.getByRole('alert').textContent).toContain('That name is taken');
  });
});

describe('deployment rows and the deploy message', () => {
  const project = {
    id: 'p1', name: 'site', cohortId: null, slug: 'site', description: null, source: 'GITHUB', type: 'STATIC',
    githubUrl: 'https://github.com/o/r', branch: 'main', isPrivate: false, useStaticHosting: true, autoDeploy: false,
    createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', previousDeployedCommit: null,
    deployments: [{
      id: 'd1', status: 'FAILED', subdomain: null, containerPort: null, buildStep: null, buildLog: null,
      failureReason: null, commitHash: null, startedAt: null, completedAt: null,
      createdAt: '2026-11-01T00:00:00.000Z', imageTag: null, rollbackOfId: null,
    }],
  };
  const ok = (body: unknown): Promise<unknown> => Promise.resolve({ ok: true, json: async () => body });
  let resolveRetry: (res: unknown) => void;

  beforeEach(() => {
    global.fetch = jest.fn((url: string) => {
      if (url === '/api/projects/p1') return ok({ success: true, data: project });
      if (url === '/api/projects/p1/deployments/d1/retry') return new Promise((r) => { resolveRetry = r; });
      if (url === '/api/projects/p1/deploy') return ok({ success: true, data: { queued: false } });
      return Promise.resolve({ ok: false, json: async () => ({ success: false }) });
    }) as unknown as typeof fetch;
  });

  async function openDeployments(): Promise<void> {
    render(<ProjectDetailPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Deployments' }))[0]);
    await screen.findByRole('button', { name: 'Retry' });
  }

  it('keeps a name on the spinner button and announces a row action error', async () => {
    await openDeployments();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.getByRole('button', { name: 'Retrying…' })).toBeTruthy();

    await act(async () => {
      resolveRetry({ ok: false, json: async () => ({ error: { message: 'Retry is not allowed right now' } }) });
    });
    expect((await screen.findByRole('alert')).textContent).toBe('Retry is not allowed right now');
  });

  it('announces the deploy message through a status region mounted before it', async () => {
    await openDeployments();
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Redeploy' })); });
    expect(status.textContent).toBe('Deployment started.');
  });
});
