/**
 * @jest-environment jsdom
 */
import { Suspense } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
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

it('the review page counts the checks left', async () => {
  mockRequest.mockResolvedValue({
    project: { id: 'p1', name: 'Bakes', slug: 'bakes', type: 'WORDPRESS', stoppedAt: null, user: { name: 'Fathima', email: 'f@example.com' }, liveDeployment: null },
    showcase: { shortDescription: 'A bakery', tags: ['seo'], liveUrl: null, reviewStatus: 'SUBMITTED', submittedAt: null, reviewChecks: [], reviewNote: null, verifiedAt: null },
    queue: [], canReview: true,
  });
  await act(async () => { render(<Suspense><ReviewPage params={Promise.resolve({ cohortId: 'c1', projectId: 'p1' })} /></Suspense>); });
  const boxes = await screen.findAllByRole('checkbox');
  boxes.slice(0, 2).forEach((b) => fireEvent.click(b));
  expect(screen.getByText('2 checks left.')).toBeTruthy();
  fireEvent.click(boxes[2]);
  expect(screen.getByText('1 check left.')).toBeTruthy();
  fireEvent.click(boxes[3]);
  expect(screen.getByText('Ready to verify.')).toBeTruthy();
});
