/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { ProjectTile, type ProjectItem } from '@/components/features/project-tile';

const failed = (buildStep: string | null, failureReason: string | null): ProjectItem => ({
  id: 'p1', name: 'shop', slug: 'shop', description: null, source: 'GITHUB', type: 'NODEJS', githubUrl: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  deployments: [{ id: 'd1', status: 'FAILED', subdomain: null, containerPort: null, buildStep, failureReason, createdAt: '2026-11-30T10:00:00.000Z' }],
});

describe('ProjectTile with a failed deployment', () => {
  it('says where and why it failed, and links to the build log', () => {
    render(<ProjectTile project={failed('STARTING', 'The app did not start listening on port 3000 within 60s.')} onCopyUrl={jest.fn()} copiedUrl={null} />);
    expect(screen.getByText(/The app did not start listening on port 3000/).textContent).toBe(
      'Failed while starting the app: The app did not start listening on port 3000 within 60s.',
    );
    expect(screen.getByRole('link', { name: 'View build log' }).getAttribute('href')).toBe('/projects/p1?tab=deployments');
  });

  it('falls back to "Deployment failed" when neither the step nor the reason is known', () => {
    render(<ProjectTile project={failed(null, null)} onCopyUrl={jest.fn()} copiedUrl={null} />);
    expect(screen.getByText('Deployment failed')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View build log' })).toBeTruthy();
  });
});
