/**
 * @jest-environment jsdom
 */
import { Suspense } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import BatchProjectsPage from '@/app/(dashboard)/dashboard/batches/[cohortId]/page';

jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
jest.mock('sonner', () => ({ toast: { error: jest.fn() } }));
jest.mock('@/components/features/add-students-dialog', () => ({ AddStudentsDialog: () => null }));
const mockRequest = jest.fn();
jest.mock('@/lib/api-request', () => ({ apiRequest: (url: string) => mockRequest(url) }));

const project = (id: string, showcase: Record<string, unknown> | null) => ({
  id, name: id, slug: id, type: 'WORDPRESS', isPrivate: false, stoppedAt: null,
  user: { id: `u-${id}`, email: `${id}@example.com`, name: null },
  showcase: showcase && { isPublished: true, submittedAt: null, reviewedAt: null, verifiedAt: null, ...showcase },
  deployments: [{ id: `d-${id}`, status: 'DEPLOYED', containerPort: null, createdAt: '2026-11-02T00:00:00.000Z', buildStep: null, failureReason: null }],
  liveDeployment: { id: `d-${id}`, containerPort: null },
});

describe('the mentor batch page and the hub', () => {
  it('shows each project’s hub status, the waiting banner and a tile that lists the queue oldest first', async () => {
    mockRequest.mockImplementation(async (url: string) => url.endsWith('/projects')
      ? [
        project('later', { reviewStatus: 'SUBMITTED', submittedAt: '2026-12-29T00:00:00.000Z' }),
        project('first', { reviewStatus: 'SUBMITTED', submittedAt: '2026-12-28T00:00:00.000Z' }),
        project('bakes', { reviewStatus: 'VERIFIED', verifiedAt: '2026-12-18T00:00:00.000Z' }),
        project('yoga', null),
      ]
      : {
        cohort: { id: 'c1', name: 'DM Dec', program: 'Digital Marketing', startsAt: '2026-12-01T00:00:00.000Z', endsAt: '2027-02-28T00:00:00.000Z', archivedAt: null },
        joinLink: null,
        students: [],
      });
    await act(async () => {
      render(<Suspense><BatchProjectsPage params={Promise.resolve({ cohortId: 'c1' })} /></Suspense>);
    });
    await screen.findByText('2 projects are waiting for you');
    expect(screen.getByRole('link', { name: 'Start reviewing' }).getAttribute('href')).toBe('/dashboard/batches/c1/review/first');
    expect(screen.getAllByRole('link', { name: /Review$/ })).toHaveLength(2);
    expect(screen.getByRole('link', { name: /View on hub/ }).getAttribute('href')).toBe('/explore/bakes');

    fireEvent.click(screen.getByRole('button', { name: /Waiting for review/ }));
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1).map((r) => r.textContent ?? '');
    expect(rows).toEqual([expect.stringContaining('first'), expect.stringContaining('later')]);
  });
});
