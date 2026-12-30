/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen } from '@testing-library/react';

const mockState = {
  session: null as null | { email: string; mustResetPassword: boolean },
  courses: [] as { id: string; slug: string; name: string }[],
  items: [] as unknown[],
  cohortId: undefined as string | undefined,
};
const mockGetPublished = jest.fn(async (_opts: unknown) => ({ items: mockState.items, total: mockState.items.length }));
jest.mock('next/navigation', () => ({}));
jest.mock('@/lib/get-session', () => ({ getSessionFromCookies: async () => mockState.session }));
jest.mock('@/services/cohort', () => ({ cohortService: { exploreFilter: async () => ({ cohorts: [], cohortId: mockState.cohortId }) } }));
jest.mock('@/services/course', () => ({ courseService: { list: async () => mockState.courses } }));
jest.mock('@/services/showcase/showcase.service', () => ({
  showcaseService: { getPublished: (opts: unknown) => mockGetPublished(opts) },
}));

import { ExploreGrid } from '@/components/features/explore-grid';
import ExplorePage from '@/app/explore/page';

const item = (featured: boolean): unknown => ({
  id: 's1', shortDescription: 'A bakery site', tags: ['website'], featured, course: { name: 'Digital Marketing', slug: 'dm' },
  project: { id: 'p1', name: 'Bakes', slug: 'bakes', type: 'STATIC', user: { name: 'Anjali R.', handle: 'anjali' } },
});
const open = async (searchParams: Record<string, string | string[]> = {}): Promise<void> => { render(await ExplorePage({ searchParams: Promise.resolve(searchParams) })); };

beforeEach(() => {
  global.IntersectionObserver = class { observe(): void {} disconnect(): void {} } as never;
  Object.assign(mockState, { session: null, courses: [{ id: 'k1', slug: 'dm', name: 'Digital Marketing' }], items: [item(true)], cohortId: undefined });
});

describe('/explore', () => {
  it('shows the featured project as project of the month, and keeps it in the grid', async () => {
    await open();
    expect(screen.getByText('Project of the month')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /Bakes/ })).toHaveLength(2);
    expect(screen.getByText('1 project')).toBeTruthy();
  });

  it.each<Record<string, string>>([{ tag: 'website' }, { q: 'bakes' }, { course: 'dm' }])('has no project of the month with the filter %j', async (filter) => {
    await open(filter);
    expect(screen.queryByText('Project of the month')).toBeNull();
    expect(screen.getAllByRole('link', { name: /Bakes/ })).toHaveLength(1);
  });

  it('has no project of the month inside a batch, or when nothing is featured', async () => {
    mockState.cohortId = 'c1';
    await open({ cohortId: 'c1' });
    mockState.cohortId = undefined;
    mockState.items = [item(false)];
    await open();
    expect(screen.queryByText('Project of the month')).toBeNull();
  });

  it.each([[null, '/login'], [{ email: 'ada@example.com', mustResetPassword: false }, '/dashboard']])('sends "Add your project" of %j to %s', async (session, href) => {
    mockState.session = session;
    await open();
    const links = screen.getAllByRole('link', { name: 'Add your project' });
    expect(links.map((l) => l.getAttribute('href'))).toEqual([href, href]);
  });

  it('links to the course filters only when there is a course', async () => {
    await open();
    expect(screen.getByRole('link', { name: 'Courses' }).getAttribute('href')).toBe('/explore#courses');
    expect(document.getElementById('courses')).toBeTruthy();
    document.body.innerHTML = '';
    mockState.courses = [];
    await open();
    expect(screen.queryByRole('link', { name: 'Courses' })).toBeNull();
  });

  it('tells an empty hub from filters that match nothing, an unknown course included', async () => {
    mockState.items = [];
    await open();
    expect(screen.getByText('No projects here yet')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Clear filters' })).toBeNull();
    document.body.innerHTML = '';
    await open({ course: 'nope' });
    expect(screen.getByRole('link', { name: 'Clear filters' })).toBeTruthy();
  });

  it('marks the active filters, and keeps the others when one changes or a search is made', async () => {
    await open({ tag: 'website', q: 'bakes', course: 'dm' });
    const link = (name: string): HTMLElement => screen.getByRole('link', { name });
    for (const name of ['Digital Marketing', 'Website']) expect(link(name).getAttribute('aria-current')).toBe('true');
    for (const name of ['All courses', 'All', 'SEO']) expect(link(name).getAttribute('aria-current')).toBeNull();
    expect(link('All').getAttribute('href')).toBe('/explore?q=bakes&course=dm');
    expect(Object.fromEntries(new FormData(screen.getByRole<HTMLInputElement>('textbox').form!))).toEqual({ q: 'bakes', tag: 'website', course: 'dm' });
  });

  it('takes the first value of a repeated parameter', async () => {
    await open({ tag: ['website', 'seo'], q: ['a', 'b'], course: ['dm', 'x'], cohortId: ['c1', 'c2'] });
    expect(mockGetPublished).toHaveBeenLastCalledWith(expect.objectContaining({ tag: 'website', q: 'a', courseId: 'k1' }));
  });
});

describe('loading more', () => {
  /** Stands in for a sentinel that is always in view: every observe() reports it at once. */
  const alwaysInView = (): void => {
    global.IntersectionObserver = class {
      constructor(private readonly cb: (entries: unknown[]) => void) {}
      observe(): void { this.cb([{ isIntersecting: true }]); }
      disconnect(): void {}
    } as never;
  };
  const page = (name: string): unknown => ({ ...(item(false) as object), id: name, project: { name, slug: name, user: { name: null, handle: 'ada' } } });
  const reply = (items: unknown[], total: number): unknown => ({ ok: true, json: async () => ({ success: true, data: { items, total } }) });

  it('stops after a failure until Retry is clicked', async () => {
    alwaysInView();
    const fetchMock = jest.fn(async (): Promise<unknown> => { throw new Error('offline'); });
    global.fetch = fetchMock as never;
    await act(async () => { render(<ExploreGrid initialItems={[page('One')] as never} initialTotal={2} />); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert').textContent).toContain('Failed to load more projects');
    fetchMock.mockResolvedValueOnce(reply([page('Two')], 2));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Two')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('drops a page that arrives after the filter changed', async () => {
    alwaysInView();
    let arrive: (v: unknown) => void = () => {};
    global.fetch = jest.fn(() => new Promise((resolve) => { arrive = resolve; })) as never;
    mockGetPublished.mockResolvedValueOnce({ items: [page('One')], total: 2 });
    const { rerender } = render(await ExplorePage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole('status').textContent).toBe('Loading more projects');
    mockGetPublished.mockResolvedValueOnce({ items: [page('Filtered')], total: 1 });
    rerender(await ExplorePage({ searchParams: Promise.resolve({ q: 'filtered' }) }));
    await act(async () => { arrive(reply([page('Late')], 2)); });
    expect(screen.getByText('Filtered')).toBeTruthy();
    expect(screen.queryByText('One')).toBeNull();
    expect(screen.queryByText('Late')).toBeNull();
  });
});
