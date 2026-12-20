/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { CreateProjectForm } from '@/components/features/create-project-form';
import { NETWORK_ERROR } from '@/lib/utils';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), refresh: jest.fn() }),
}));
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }));

type Reply = { ok: boolean; body: unknown } | 'network-error';

let createReply: Reply;
let deployReply: () => Promise<Reply>;
let fetchMock: jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  createReply = { ok: true, body: { success: true, data: { id: 'p1', name: 'my-site' } } };
  deployReply = async () => ({ ok: true, body: { success: true, data: { deploymentId: 'd1', queued: false } } });
  fetchMock = jest.fn(async (url: string) => {
    let reply: Reply = { ok: true, body: { success: true, data: [] } };
    if (url === '/api/projects') reply = createReply;
    if (url === '/api/projects/p1/deploy') reply = await deployReply();
    if (reply === 'network-error') throw new TypeError('Failed to fetch');
    const { ok, body } = reply;
    // An Error body stands for a reply that is not JSON, such as an HTML error page.
    return { ok, json: async () => { if (body instanceof Error) throw body; return body; } };
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

async function submit(onSuccess = jest.fn()): Promise<{ onSuccess: jest.Mock; unmount: () => void }> {
  const { unmount } = render(<CreateProjectForm embedded onSuccess={onSuccess} />);
  // Let the providers load so their state settles before the form is used.
  await screen.findAllByText('Connect account');
  fireEvent.change(screen.getByPlaceholderText('https://github.com/username/repo'), {
    target: { value: 'https://github.com/acme/my-site' },
  });
  fireEvent.change(screen.getByPlaceholderText('my-awesome-app'), { target: { value: 'my-site' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
  return { onSuccess, unmount };
}

/** Holds the deploy request open until the returned function is called. */
function holdDeploy(): () => void {
  let finish: () => void = () => {};
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  const original = deployReply;
  deployReply = async () => { await gate; return original(); };
  return finish;
}

const calledUrls = (): string[] => fetchMock.mock.calls.map(([url]) => url as string);

it('creates the project, starts its deploy, then opens its deployments tab', async () => {
  const finishDeploy = holdDeploy();
  const { onSuccess } = await submit();

  const button = await screen.findByRole('button', { name: 'Starting deploy…' });
  expect((button as HTMLButtonElement).disabled).toBe(true);
  expect(mockPush).not.toHaveBeenCalled();

  await act(async () => finishDeploy());

  await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/projects/p1?tab=deployments'));
  expect(calledUrls().filter((url) => url.startsWith('/api/projects'))).toEqual(['/api/projects', '/api/projects/p1/deploy']);
  expect(fetchMock).toHaveBeenCalledWith('/api/projects/p1/deploy', { method: 'POST' });
  expect(onSuccess).toHaveBeenCalledTimes(1);
  expect(toast.error).not.toHaveBeenCalled();
});

it('still opens the project and shows why when the deploy is refused', async () => {
  const message = 'Deployment limit reached: you can start 10 deployments per hour. Try again in 12 minutes.';
  deployReply = async () => ({ ok: false, body: { success: false, error: { message } } });

  const { onSuccess } = await submit();

  await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/projects/p1?tab=deployments'));
  expect(toast.error).toHaveBeenCalledWith('Project created, but the deploy did not start', { description: message });
  expect(onSuccess).toHaveBeenCalledTimes(1);
});

it('falls back to the retry hint when a refused deploy reply is not JSON', async () => {
  deployReply = async () => ({ ok: false, body: new SyntaxError('Unexpected token <') });

  await submit();

  await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/projects/p1?tab=deployments'));
  expect(toast.error).toHaveBeenCalledWith('Project created, but the deploy did not start', {
    description: 'Press Deploy on the project page to try again.',
  });
});

it('still opens the project when the deploy request cannot reach the server', async () => {
  deployReply = async () => 'network-error';

  await submit();

  await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/projects/p1?tab=deployments'));
  expect(toast.error).toHaveBeenCalledWith('Project created, but the deploy did not start', {
    description: NETWORK_ERROR,
  });
});

it('stays in the form with the error when the project cannot be created', async () => {
  createReply = { ok: false, body: { success: false, error: { message: 'Project quota reached' } } };

  const { onSuccess } = await submit();

  expect(await screen.findByText('Project quota reached')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Create project' }) as HTMLButtonElement).disabled).toBe(false);
  expect(calledUrls()).not.toContain('/api/projects/p1/deploy');
  expect(mockPush).not.toHaveBeenCalled();
  expect(onSuccess).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
});

it('does not navigate if the form was closed while the deploy was starting', async () => {
  const finishDeploy = holdDeploy();
  const { onSuccess, unmount } = await submit();
  await screen.findByRole('button', { name: 'Starting deploy…' });

  // Closing the dialog unmounts the form.
  unmount();
  await act(async () => finishDeploy());

  await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
  expect(mockPush).not.toHaveBeenCalled();
});

describe('a one-click WordPress site', () => {
  async function openWordPress(): Promise<void> {
    render(<CreateProjectForm embedded />);
    await screen.findAllByText('Connect account');
    fireEvent.click(screen.getByRole('button', { name: /New WordPress site/ }));
  }

  it('asks only for a name, then creates and deploys it with no repository', async () => {
    await openWordPress();
    expect(screen.queryByPlaceholderText('https://github.com/username/repo')).toBeNull();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'my-blog' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create WordPress site' }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/projects/p1?tab=deployments'));
    const createCall = fetchMock.mock.calls.find(([url]) => url === '/api/projects');
    expect(JSON.parse(createCall![1].body)).toEqual({ name: 'my-blog', source: 'TEMPLATE', type: 'WORDPRESS' });
    expect(calledUrls()).toContain('/api/projects/p1/deploy');
  });

  it('goes back to the repository form', async () => {
    await openWordPress();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByPlaceholderText('https://github.com/username/repo')).toBeTruthy();
  });

  it('cannot be started while a repository project is being created', async () => {
    const finishDeploy = holdDeploy();
    await submit();
    await screen.findByRole('button', { name: 'Starting deploy…' });
    expect((screen.getByRole('button', { name: /New WordPress site/ }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => finishDeploy());
  });

  it('focuses the name field on opening, and the WordPress button again on Back', async () => {
    await openWordPress();
    expect(document.activeElement).toBe(screen.getByLabelText('Name'));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /New WordPress site/ }));
  });
});
