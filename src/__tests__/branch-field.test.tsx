/**
 * @jest-environment jsdom
 */
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
}));

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CreateProjectForm } from '@/components/features/create-project-form';
import { BranchField } from '@/components/features/branch-field';
import { MAX_BRANCH_PAGES } from '@/lib/providers/branches';

const realFetch = global.fetch;
afterAll(() => { global.fetch = realFetch; });

const reply = (body: unknown, status = 200) => ({ ok: status < 300, status, json: async () => body, text: async () => '' });

function serve(answer: (url: string) => ReturnType<typeof reply>): jest.Mock {
  const mock = jest.fn(async (url: string) => answer(url));
  global.fetch = mock as unknown as typeof fetch;
  return mock;
}

describe('create form', () => {
  const paste = async (): Promise<void> => {
    render(<CreateProjectForm embedded />);
    const input = screen.getByPlaceholderText('https://github.com/username/repo');
    fireEvent.change(input, { target: { value: 'https://github.com/acme/site' } });
    fireEvent.blur(input);
  };

  it("selects a pasted repo's default branch and detects on it", async () => {
    const mock = serve((url) => reply({ success: true, data: url.endsWith('/branches') ? { defaultBranch: 'master', branches: ['master', 'dev'] } : [] }));
    await paste();
    await waitFor(() => expect((screen.getByLabelText('Branch') as HTMLSelectElement).value).toBe('master'));
    expect(screen.getByLabelText('Branch').tagName).toBe('SELECT');
    const detect = mock.mock.calls.find(([url]) => url === '/api/detect-type') as unknown as [string, { body: string }];
    expect(JSON.parse(detect[1].body).branch).toBe('master');
  });

  it('keeps the text input when the lookup fails', async () => {
    const mock = serve((url) => (url.endsWith('/branches') ? reply({ success: false }, 404) : reply({ success: true, data: [] })));
    await paste();
    await waitFor(() => expect(mock.mock.calls.some(([url]) => url === '/api/detect-type')).toBe(true));
    expect(screen.getByLabelText('Branch').tagName).toBe('INPUT');
  });

  const deferred = (): { promise: Promise<ReturnType<typeof reply>>; resolve: (r: ReturnType<typeof reply>) => void } => {
    let resolve!: (r: ReturnType<typeof reply>) => void;
    return { promise: new Promise((r) => { resolve = r; }), resolve };
  };
  const detectBranches = (mock: jest.Mock): string[] => mock.mock.calls
    .filter(([url]) => url === '/api/detect-type')
    .map(([, init]) => JSON.parse((init as { body: string }).body).branch);

  it('keeps and detects on a branch typed while the list loads', async () => {
    const lookup = deferred();
    const mock = jest.fn(async (url: string) => (url.endsWith('/branches') ? lookup.promise : reply({ success: true, data: [] })));
    global.fetch = mock as unknown as typeof fetch;
    await paste();
    fireEvent.change(screen.getByLabelText('Branch'), { target: { value: 'feature' } });
    await act(async () => { lookup.resolve(reply({ success: true, data: { defaultBranch: 'master', branches: ['master', 'dev'] } })); });
    await waitFor(() => expect(detectBranches(mock)).toEqual(['feature']));
    expect((screen.getByLabelText('Branch') as HTMLSelectElement).value).toBe('feature');
  });

  it("drops a reply for a URL that has since changed", async () => {
    const first = deferred();
    const mock = jest.fn(async (url: string, init?: { body?: string }) => {
      if (!url.endsWith('/branches')) return reply({ success: true, data: [] });
      return JSON.parse(init!.body!).repoUrl.endsWith('/site')
        ? first.promise
        : reply({ success: true, data: { defaultBranch: 'dev', branches: ['dev', 'next'] } });
    });
    global.fetch = mock as unknown as typeof fetch;
    await paste();
    const input = screen.getByPlaceholderText('https://github.com/username/repo');
    fireEvent.change(input, { target: { value: 'https://github.com/acme/other' } });
    fireEvent.blur(input);
    await waitFor(() => expect((screen.getByLabelText('Branch') as HTMLSelectElement).value).toBe('dev'));
    await act(async () => { first.resolve(reply({ success: true, data: { defaultBranch: 'master', branches: ['master', 'old'] } })); });
    const options = [...(screen.getByLabelText('Branch') as HTMLSelectElement).options].map((o) => o.value);
    expect(options).not.toContain('old');
    expect((screen.getByLabelText('Branch') as HTMLSelectElement).value).toBe('dev');
    expect(detectBranches(mock)).toEqual(['dev']);
  });
});

describe('branch field', () => {
  it('says when the list was cut at the page cap', () => {
    const many = Array.from({ length: MAX_BRANCH_PAGES * 100 }, (_, i) => `b${i}`);
    const { rerender } = render(<BranchField id="b" value="b0" onChange={() => {}} branches={many.slice(1)} />);
    expect(screen.queryByText(/Showing the first/)).toBeNull();
    rerender(<BranchField id="b" value="b0" onChange={() => {}} branches={many} />);
    expect(screen.getByText(/Showing the first 300 branches/)).toBeTruthy();
  });
});
