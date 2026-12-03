/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ProjectList, type ProjectItem } from '@/components/features/project-list';
import { browser } from '@/lib/fetch-or-login';

const project = (id: string, status = 'DEPLOYED'): ProjectItem => ({
  id, name: `site-${id}`, slug: `site-${id}`, description: null, source: 'UPLOAD', type: 'STATIC', githubUrl: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  deployments: [{ id: `d-${id}`, status, subdomain: `site-${id}`, containerPort: null, buildStep: null, createdAt: '2026-11-01T00:00:00.000Z' }],
});
const ok = (data: ProjectItem[]) => ({ status: 200, ok: true, json: async () => ({ success: true, data, quota: { used: data.length, limit: 5, available: 5 - data.length } }) });
const fail = (status: number, message?: string) => ({ status, ok: false, json: async () => ({ success: false, ...(message ? { error: { message } } : {}) }) });

let assign: jest.SpyInstance;
beforeEach(() => {
  assign = jest.spyOn(browser, 'assign').mockImplementation(() => {});
  browser.leaving = undefined;
});
afterEach(() => jest.restoreAllMocks());

describe('ProjectList', () => {
  it('shows the error with Retry, not "No projects yet", when the list fails, and Retry loads it', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce(fail(500, 'Database is busy')).mockResolvedValueOnce(ok([project('a')])) as never;
    render(<ProjectList />);

    expect((await screen.findByRole('alert')).textContent).toBe('Database is busy');
    expect(screen.queryByText(/No projects yet/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('site-a')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the notice and focus on the button while retrying, and after a failed retry', async () => {
    let finishRetry: (value: unknown) => void = () => {};
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(fail(500, 'Database is busy'))
      .mockReturnValueOnce(new Promise((resolve) => { finishRetry = resolve; })) as never;
    render(<ProjectList />);
    const retry = await screen.findByRole('button', { name: 'Retry' });
    retry.focus();

    fireEvent.click(retry);
    expect(screen.getByRole('button', { name: 'Retrying…' })).toBe(document.activeElement);
    expect(screen.getByRole('alert').textContent).toBe('Database is busy');
    fireEvent.click(retry);
    expect(global.fetch).toHaveBeenCalledTimes(2);

    await act(async () => finishRetry(fail(503, 'Still busy')));
    expect(screen.getByRole('alert').textContent).toBe('Still busy');
    expect(screen.getByRole('button', { name: 'Retry' })).toBe(document.activeElement);
  });

  it('announces a failed retry again when the message is the same', async () => {
    global.fetch = jest.fn().mockResolvedValue(fail(500, 'Database is busy')) as never;
    render(<ProjectList />);
    const first = await screen.findByRole('alert');

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })));
    const second = screen.getByRole('alert');
    expect(second.textContent).toBe('Database is busy');
    expect(second).not.toBe(first);
  });

  it('shows a generic error when the request itself fails', async () => {
    global.fetch = jest.fn().mockRejectedValue(new TypeError('Failed to fetch')) as never;
    render(<ProjectList />);
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load your projects.');
  });

  it('keeps the grid on screen while a refresh loads, and when it fails', async () => {
    let finishRefresh: (value: unknown) => void = () => {};
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(ok([project('a'), project('b')]))
      .mockReturnValueOnce(new Promise((resolve) => { finishRefresh = resolve; })) as never;
    const { rerender } = render(<ProjectList onRefresh={0} />);
    expect(await screen.findByText('site-a')).toBeTruthy();

    rerender(<ProjectList onRefresh={1} />);
    expect(screen.queryByText('Loading…')).toBeNull();
    expect(screen.getByText('site-b')).toBeTruthy();

    await act(async () => finishRefresh(fail(503)));
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load your projects.');
    expect(screen.getByText('site-a')).toBeTruthy();
    expect(screen.getByText('site-b')).toBeTruthy();
  });

  it('shows the empty state only after a successful empty load', async () => {
    global.fetch = jest.fn().mockResolvedValue(ok([])) as never;
    render(<ProjectList />);
    expect(screen.getByText('Loading…')).toBeTruthy();
    expect(await screen.findByText(/No projects yet/)).toBeTruthy();
  });

  it('goes to /login with the dashboard as from when the session has ended', async () => {
    window.history.pushState({}, '', '/dashboard');
    global.fetch = jest.fn(async (url: string) => (url === '/api/auth/impersonation/exit' ? ok([]) : fail(401, 'Session has been revoked'))) as never;
    render(<ProjectList />);
    await act(async () => {});
    expect(assign).toHaveBeenCalledWith('/login?from=%2Fdashboard');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Loading…')).toBeTruthy();
  });

  it('does not redirect on a 403', async () => {
    global.fetch = jest.fn().mockResolvedValue(fail(403, 'Set a new password before continuing')) as never;
    render(<ProjectList />);
    expect((await screen.findByRole('alert')).textContent).toBe('Set a new password before continuing');
    expect(assign).not.toHaveBeenCalled();
  });
});
