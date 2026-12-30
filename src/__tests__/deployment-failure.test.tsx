/**
 * @jest-environment jsdom
 */
import { Suspense } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { DeploymentFailure } from '@/components/features/deployment-failure';
import BatchProjectsPage from '@/app/(dashboard)/dashboard/batches/[cohortId]/page';

jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
jest.mock('sonner', () => ({ toast: { error: jest.fn() } }));
jest.mock('@/components/features/add-students-dialog', () => ({ AddStudentsDialog: () => null }));
const mockRequest = jest.fn();
jest.mock('@/lib/api-request', () => ({ apiRequest: (url: string) => mockRequest(url) }));

describe('DeploymentFailure', () => {
  it('names the step in plain words, then the reason', () => {
    render(<DeploymentFailure buildStep="BUILDING_IMAGE" failureReason='npm error Missing script: "build"' />);
    expect(screen.getByText(/Failed while building/).closest('p')?.textContent).toBe('Failed while building: npm error Missing script: "build"');
  });

  it('shows what is known for older deployments, and nothing when neither is', () => {
    const { container, rerender } = render(<DeploymentFailure buildStep="STARTING" failureReason={null} />);
    expect(container.textContent).toBe('Failed while starting the app');
    rerender(<DeploymentFailure buildStep={null} failureReason="The project has no repository to build from." />);
    expect(container.textContent).toBe('Failed: The project has no repository to build from.');
    rerender(<DeploymentFailure buildStep={null} failureReason={null} />);
    expect(container.textContent).toBe('');
  });
});

describe('the mentor batch page', () => {
  it("shows why a student's latest deployment failed", async () => {
    mockRequest.mockImplementation(async (url: string) => url.endsWith('/projects')
      ? [{
        id: 'p1', name: 'portfolio', slug: 'portfolio', type: 'NODEJS', isPrivate: false,
        user: { id: 's1', email: 'student@entri.me', name: null },
        deployments: [{ id: 'd1', status: 'FAILED', containerPort: null, createdAt: '2026-11-01T00:00:00.000Z', buildStep: 'CLONING', failureReason: 'fatal: Remote branch dev not found in upstream origin' }],
      }]
      : {
        cohort: { id: 'c1', name: 'FSD', program: 'Full Stack', startsAt: '2026-11-01T00:00:00.000Z', endsAt: '2027-01-01T00:00:00.000Z', archivedAt: null },
        joinLink: null,
        students: [],
      });
    await act(async () => {
      render(<Suspense><BatchProjectsPage params={Promise.resolve({ cohortId: 'c1' })} /></Suspense>);
    });
    expect((await screen.findByText(/Failed while getting the code/)).closest('p')?.textContent)
      .toBe('Failed while getting the code: fatal: Remote branch dev not found in upstream origin');
  });

  it.each([[null, true], ['2026-11-03T00:00:00.000Z', false]])('after a failed redeploy, links the live site unless it is stopped (stoppedAt %s)', async (stoppedAt, linked) => {
    mockRequest.mockImplementation(async (url: string) => url.endsWith('/projects')
      ? [{
        id: 'p1', name: 'portfolio', slug: 'portfolio', type: 'NODEJS', isPrivate: false, stoppedAt,
        user: { id: 's1', email: 'student@entri.me', name: null },
        deployments: [{ id: 'd2', status: 'FAILED', containerPort: null, createdAt: '2026-11-02T00:00:00.000Z', buildStep: null, failureReason: null }],
        liveDeployment: { id: 'd1', containerPort: null },
      }]
      : { cohort: { id: 'c1', name: 'FSD', program: 'Full Stack', startsAt: '2026-11-01T00:00:00.000Z', endsAt: '2027-01-01T00:00:00.000Z', archivedAt: null }, joinLink: null, students: [] });
    await act(async () => {
      render(<Suspense><BatchProjectsPage params={Promise.resolve({ cohortId: 'c1' })} /></Suspense>);
    });
    await screen.findByText('portfolio');
    expect(!!screen.queryByRole('link', { name: /Open site/ })).toBe(linked);
    expect(!!screen.queryByText('Previous version still live.')).toBe(linked);
  });

  it('filters projects from the tiles, and jumps from a student to their projects', async () => {
    const project = (id: string, userId: string, status: string | null) => ({
      id, name: id, slug: id, type: 'NODEJS', isPrivate: false, stoppedAt: null,
      user: { id: userId, email: `${userId}@example.com`, name: null },
      deployments: status ? [{ id: `d-${id}`, status, containerPort: null, createdAt: '2026-11-02T00:00:00.000Z', buildStep: null, failureReason: null }] : [],
      liveDeployment: status === 'DEPLOYED' ? { id: `d-${id}`, containerPort: null } : null,
    });
    mockRequest.mockImplementation(async (url: string) => url.endsWith('/projects')
      ? [project('blog', 's1', 'DEPLOYED'), project('shop', 's1', 'FAILED'), project('notes', 's2', null)]
      : {
        cohort: { id: 'c1', name: 'FSD', program: 'Full Stack', startsAt: '2026-11-01T00:00:00.000Z', endsAt: '2027-01-01T00:00:00.000Z', archivedAt: null },
        joinLink: null,
        students: [
          { userId: 's1', email: 's1@example.com', name: null, joinedAt: '2026-11-01T00:00:00.000Z', passwordSet: true, projectCount: 2 },
          { userId: 's2', email: 's2@example.com', name: null, joinedAt: '2026-11-01T00:00:00.000Z', passwordSet: false, projectCount: 1 },
        ],
      });
    await act(async () => {
      render(<Suspense><BatchProjectsPage params={Promise.resolve({ cohortId: 'c1' })} /></Suspense>);
    });
    const rows = (): string[] => within(screen.getByRole('table')).getAllByRole('row').slice(1).map((r) => r.textContent ?? '');
    await screen.findByText('blog');
    expect(rows()).toHaveLength(3);

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'blog' } });
    expect(rows()).toEqual([expect.stringContaining('blog')]);
    // A tile is a fresh filter: the search above must not narrow it.
    fireEvent.click(screen.getByRole('button', { name: /Failed latest build/ }));
    expect(rows()).toEqual([expect.stringContaining('shop')]);
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: /Never deployed/ }));
    expect(rows()).toEqual([expect.stringContaining('notes')]);

    fireEvent.click(screen.getByRole('button', { name: /Haven't set a password/ }));
    expect(rows()).toEqual([expect.stringContaining('s2@example.com')]);
    fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
    fireEvent.click(screen.getByRole('button', { name: '2 projects' }));
    expect(rows().map((r) => r.includes('s1@example.com'))).toEqual([true, true]);
  });
});
