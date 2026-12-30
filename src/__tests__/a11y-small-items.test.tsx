/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import ExplorePage from '@/app/explore/page';
import ExploreToolPage from '@/app/explore/[slug]/page';
import { DialogFooter } from '@/components/ui/dialog';
import { DragDropZone } from '@/components/features/drag-drop-zone';
import { ProjectTerminal } from '@/components/features/terminal';

jest.mock('next/navigation', () => ({
  notFound: () => { throw new Error('not found'); },
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
}));
jest.mock('@/lib/get-session', () => ({ getSessionFromCookies: async () => null }));
jest.mock('@/services/cohort', () => ({ cohortService: { exploreFilter: async () => ({ cohorts: [], cohortId: undefined }) } }));
jest.mock('@/repositories/showcase.repository', () => ({ showcaseRepository: {} }));
jest.mock('@/services/course', () => ({ courseService: { list: async () => [] } }));
jest.mock('@/services/showcase/showcase.service', () => ({
  SHOWCASE_TAGS: ['api'],
  showcaseService: {
    getPublished: async () => ({ items: [], total: 0 }),
    getPublicBySlug: async () => ({
      project: { type: 'STATIC', name: 'Site', slug: 'site', user: { name: null, handle: 'ada' } },
      shortDescription: 'A site', tags: [], viewCount: 0, liveUrl: null, repoUrl: null, contactUrl: null, publishedAt: null,
      verifiedAt: null, reviewChecks: [], verifiedBy: null,
    }),
  },
}));

/** A link styled as a button is one tab stop: it holds no button of its own. */
function expectSingleTabStop(name: string): void {
  const link = screen.getByRole('link', { name });
  expect(link.querySelector('button')).toBeNull();
  expect(link.className).toContain('inline-flex');
}

describe('links styled as buttons', () => {
  it('the explore page and its empty grid render Sign in, Browse projects and Clear filters as single links', async () => {
    render(await ExplorePage({ searchParams: Promise.resolve({ q: 'nothing' }) }));
    expectSingleTabStop('Sign in');
    expectSingleTabStop('Browse projects');
    expectSingleTabStop('Clear filters');
  });

  it('the explore tool page renders Sign in as a single link', async () => {
    render(await ExploreToolPage({ params: Promise.resolve({ slug: 'site' }) }));
    expectSingleTabStop('Sign in');
  });
});

it('DialogFooter spaces stacked buttons with a gap', () => {
  const { container } = render(<DialogFooter><button>Cancel</button><button>Delete</button></DialogFooter>);
  const classes = (container.firstChild as HTMLElement).className.split(/\s+/);
  expect(classes).toContain('gap-2');
  expect(classes).not.toContain('sm:space-x-2');
});

it('the drop zone names what its file picker can choose, and keeps the drop hint as its description', () => {
  render(<DragDropZone uploadProjects={[]} />);
  const zone = screen.getByRole('button', {
    name: 'Browse files: choose a ZIP file or HTML page to publish',
    description: /Drop a site folder, ZIP file or HTML page here.*Drop built output only/,
  });
  expect(zone.querySelector('input[type="file"]')?.getAttribute('accept')).toBe('.zip,.html,.htm');
});

describe('ProjectTerminal', () => {
  let finish: () => void;

  beforeEach(() => {
    global.fetch = jest.fn(() => new Promise((resolve) => {
      finish = () => resolve({ ok: true, json: async () => ({ data: { stdout: 'ok', stderr: '', exitCode: 0 } }) } as Response);
    })) as never;
  });

  const input = (): HTMLInputElement => screen.getByRole('textbox', { name: 'Terminal command' });

  async function runCommand(beforeFinish: () => void): Promise<void> {
    input().focus();
    fireEvent.change(input(), { target: { value: 'ls' } });
    fireEvent.submit(input().closest('form')!);
    beforeFinish();
    await act(async () => { finish(); });
    await screen.findByText('ok');
  }

  it('does not take focus on mount', () => {
    render(<ProjectTerminal projectId="p1" containerName="site" />);
    expect(document.activeElement).not.toBe(input());
  });

  it('returns focus to the input after a command run from it', async () => {
    render(<ProjectTerminal projectId="p1" containerName="site" />);
    // Browsers move focus off the input while it is disabled for the run.
    await runCommand(() => input().blur());
    expect(document.activeElement).toBe(input());
  });

  it('leaves focus where the user moved it while the command ran', async () => {
    render(<><ProjectTerminal projectId="p1" containerName="site" /><button>Elsewhere</button></>);
    await runCommand(() => screen.getByRole('button', { name: 'Elsewhere' }).focus());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Elsewhere' }));
  });

  it('leaves focus on the resize handle when the user tabbed to it while the command ran', async () => {
    render(<ProjectTerminal projectId="p1" containerName="site" />);
    const handle = screen.getByRole('separator', { name: 'Resize terminal' });
    await runCommand(() => handle.focus());
    expect(document.activeElement).toBe(handle);
  });

  it('resizes from the keyboard through a focusable separator, within its bounds', () => {
    render(<ProjectTerminal projectId="p1" containerName="site" />);
    const handle = screen.getByRole('separator', { name: 'Resize terminal' });
    expect(handle.tabIndex).toBe(0);
    expect(handle.getAttribute('aria-orientation')).toBe('horizontal');
    expect(handle.getAttribute('aria-valuemin')).toBe('150');
    expect(handle.getAttribute('aria-valuemax')).toBe('700');
    expect(handle.getAttribute('aria-valuenow')).toBe('320');

    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    expect(handle.getAttribute('aria-valuenow')).toBe('340');
    for (let i = 0; i < 20; i += 1) fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(handle.getAttribute('aria-valuenow')).toBe('150');
    fireEvent.keyDown(handle, { key: 'Enter' });
    expect(handle.getAttribute('aria-valuenow')).toBe('150');
  });

  it('selects a slash command on click', () => {
    render(<ProjectTerminal projectId="p1" containerName="site" />);
    fireEvent.change(input(), { target: { value: '/' } });
    fireEvent.click(screen.getByRole('button', { name: /\/env/ }));
    expect(input().value).toBe('/env ');
    expect(screen.queryByRole('button', { name: /\/env/ })).toBeNull();
  });
});
