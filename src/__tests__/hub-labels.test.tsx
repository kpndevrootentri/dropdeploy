/**
 * @jest-environment jsdom
 */
import { Suspense } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import ReviewPage from '@/app/(dashboard)/dashboard/batches/[cohortId]/review/[projectId]/page';
import { PublishPanel } from '@/components/features/publish-panel';

const mockRequest = jest.fn();
jest.mock('@/lib/api-request', () => ({ apiRequest: (url: string, init?: { method?: string }) => mockRequest(url, init), failureMessage: String }));

it('the publish button says Published the first time and Updated after that', async () => {
  mockRequest.mockImplementation(async (url: string, init?: { method?: string }) => {
    if (init?.method === 'PUT') return { id: 's1', shortDescription: 'A bakery', tags: ['website'], isPublished: true, viewCount: 0, reviewStatus: 'DRAFT', updatedAt: String(Math.random()) };
    return url.endsWith('/submit') ? { canSubmit: false, reason: null, listed: false, listedReason: null } : null;
  });
  await act(async () => { render(<PublishPanel projectId="p1" projectName="Bakes" projectSlug="bakes" />); });
  fireEvent.change(screen.getByLabelText(/Short description/), { target: { value: 'A bakery' } });
  fireEvent.click(screen.getByRole('button', { name: 'Website' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Publish to Explore' })); });
  const button = screen.getByRole('button', { name: 'Published' });
  await act(async () => { fireEvent.click(button); });
  expect(screen.getByRole('button', { name: 'Updated' })).toBeTruthy();
});

it('"How you built it" loads, counts, blocks saving over the limit, and is sent on save', async () => {
  const saved = { id: 's1', shortDescription: 'A bakery', tags: ['website'], liveUrl: null, repoUrl: null, contactUrl: null, howBuilt: 'First try', isPublished: false, viewCount: 0, reviewStatus: 'DRAFT', updatedAt: '1' };
  mockRequest.mockImplementation(async (url: string) => (url.endsWith('/submit') ? { canSubmit: false, reason: null, listed: false, listedReason: null } : saved));
  await act(async () => { render(<PublishPanel projectId="p1" projectName="Bakes" projectSlug="bakes" />); });
  const story = screen.getByLabelText<HTMLTextAreaElement>(/How you built it/);
  const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save draft' });
  expect(story.value).toBe('First try');
  expect(screen.getByText('9/1500')).toBeTruthy();

  fireEvent.change(story, { target: { value: 'x'.repeat(1501) } });
  expect(screen.getByText('1501/1500')).toBeTruthy();
  expect(story.value).toHaveLength(1501);
  expect(save.disabled).toBe(true);

  fireEvent.change(story, { target: { value: '' } });
  await act(async () => { fireEvent.click(save); });
  expect(mockRequest).toHaveBeenCalledWith('/api/projects/p1/showcase', expect.objectContaining({ method: 'PUT', body: expect.objectContaining({ howBuilt: null }) }));
});

const listing = (over: object = {}) => ({
  id: 's1', shortDescription: 'A bakery', tags: ['website'], liveUrl: null, repoUrl: null, contactUrl: null, howBuilt: 'Saved story',
  isPublished: true, viewCount: 0, reviewStatus: 'VERIFIED', updatedAt: '1', ...over,
});
const panel = (over: object = {}): React.ReactElement => <PublishPanel projectId="p1" projectName="Bakes" projectSlug="bakes" {...over} />;
/** Opens the panel on a saved listing; a save answers with what was sent. */
const openPanel = async (saved: object, props: object = {}): Promise<(ui: React.ReactElement) => void> => {
  mockRequest.mockReset();
  mockRequest.mockImplementation(async (url: string, init?: { method?: string; body?: object }) =>
    url.endsWith('/submit') ? { canSubmit: false, reason: null, listed: false, listedReason: null } : { ...saved, ...init?.body });
  let rerender!: (ui: React.ReactElement) => void;
  await act(async () => { ({ rerender } = render(panel(props))); });
  return rerender;
};
const sentBody = (): Record<string, unknown> => mockRequest.mock.calls.find(([, init]) => init?.method === 'PUT')?.[1].body;
const valueOf = (label: string): string => screen.getByLabelText<HTMLInputElement>(label).value;

it('Unpublish works with a story over the limit: the saved story is left alone and the typed one stays', async () => {
  await openPanel(listing());
  const story = screen.getByLabelText<HTMLTextAreaElement>(/How you built it/);
  expect(screen.getByRole('status').textContent).toBe('');
  fireEvent.change(story, { target: { value: 'x'.repeat(1501) } });
  expect(screen.getByRole('status').textContent).toMatch(/Shorten/);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Update listing' }).disabled).toBe(true);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Unpublish' })); });
  expect(sentBody()).toMatchObject({ isPublished: false });
  expect(sentBody().howBuilt).toBeUndefined();
  expect(story.value).toHaveLength(1501);
});

it('the skills are a named group and say which are picked', async () => {
  await openPanel(listing());
  expect(screen.getByRole('group', { name: /Skills shown.*pick up to 3/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Website', pressed: true })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'SEO', pressed: false }));
  expect(screen.getByRole('button', { name: 'SEO', pressed: true })).toBeTruthy();
});

const defaults = { defaultLiveUrl: 'https://bakes.example.com', defaultRepoUrl: 'https://git.example.com/bakes' };

it.each([['SUBMITTED'], ['VERIFIED']])('links removed from a %s listing stay removed, also when a deploy lands later', async (reviewStatus) => {
  const rerender = await openPanel(listing({ reviewStatus }));
  rerender(panel(defaults));
  expect([valueOf('Live URL'), valueOf('Repository URL')]).toEqual(['', '']);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Update listing' })); });
  expect(sentBody()).toMatchObject({ liveUrl: null, repoUrl: null });
});

it('a reopened listing ignores the defaults for removed links, except the live URL of a draft', async () => {
  await openPanel(listing(), defaults);
  expect([valueOf('Live URL'), valueOf('Repository URL')]).toEqual(['', '']);
  cleanup();
  await openPanel(listing({ reviewStatus: 'CHANGES_REQUESTED' }), defaults);
  expect([valueOf('Live URL'), valueOf('Repository URL')]).toEqual([defaults.defaultLiveUrl, '']);
  cleanup();
  const rerender = await openPanel(listing({ reviewStatus: 'DRAFT' }));
  rerender(panel(defaults));
  expect(valueOf('Live URL')).toBe(defaults.defaultLiveUrl);
});

it('a link that is only in the form has to be saved before submitting', async () => {
  await openPanel(listing({ reviewStatus: 'DRAFT' }), { ...defaults, inBatch: true });
  mockRequest.mockImplementation(async (url: string, init?: { body?: object }) =>
    url.endsWith('/submit') ? { canSubmit: true, reason: null, listed: false, listedReason: null } : { ...listing({ reviewStatus: 'DRAFT', updatedAt: '2' }), ...init?.body });
  const submit = (): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('button', { name: 'Submit for review' });
  expect(submit().disabled).toBe(true);
  expect(screen.getByText(/Save your links below first/)).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Update listing' })); });
  expect(submit().disabled).toBe(false);
});

const renderReview = async (howBuilt: string | null): Promise<void> => {
  mockRequest.mockResolvedValue({
    project: { id: 'p1', name: 'Bakes', slug: 'bakes', type: 'WORDPRESS', stoppedAt: null, user: { name: 'Fathima', email: 'f@example.com' }, liveDeployment: null },
    showcase: { shortDescription: 'A bakery', tags: ['seo'], liveUrl: null, howBuilt, reviewStatus: 'SUBMITTED', submittedAt: null, reviewChecks: [], reviewNote: null, verifiedAt: null },
    queue: [], canReview: true,
  });
  await act(async () => { render(<Suspense><ReviewPage params={Promise.resolve({ cohortId: 'c1', projectId: 'p1' })} /></Suspense>); });
};

it('the review page shows the story as text, never HTML', async () => {
  await renderReview('<b>Bold</b> plan');
  expect(await screen.findByText('<b>Bold</b> plan')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'How it was built' })).toBeTruthy();
});

it('the review page counts the checks left', async () => {
  await renderReview(null);
  expect(screen.queryByText('How it was built')).toBeNull();
  const boxes = await screen.findAllByRole('checkbox');
  boxes.slice(0, 2).forEach((b) => fireEvent.click(b));
  expect(screen.getByText('2 checks left.')).toBeTruthy();
  fireEvent.click(boxes[2]);
  expect(screen.getByText('1 check left.')).toBeTruthy();
  fireEvent.click(boxes[3]);
  expect(screen.getByText('Ready to verify.')).toBeTruthy();
});
