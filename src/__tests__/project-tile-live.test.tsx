/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { ProjectTile, type ProjectItem } from '@/components/features/project-tile';
import { getProjectUrl } from '@/components/ui/framework-logo';

const deployment = (id: string, status: string, extra: Partial<NonNullable<ProjectItem['liveDeployment']>> = {}) => ({
  id, status, subdomain: null, containerPort: null, buildStep: null, failureReason: null, createdAt: '2026-11-30T10:00:00.000Z', ...extra,
});
const live = deployment('d1', 'DEPLOYED', { subdomain: 'shop', containerPort: 4001 });

const project = (latest: ReturnType<typeof deployment>, liveDeployment: ProjectItem['liveDeployment']): ProjectItem => ({
  id: 'p1', name: 'shop', slug: 'shop', description: null, source: 'GITHUB', type: 'NODEJS', githubUrl: null,
  createdAt: '2026-11-01T00:00:00.000Z', deployments: [latest], liveDeployment,
});

const renderTile = (p: ProjectItem) => render(<ProjectTile project={p} onCopyUrl={jest.fn()} copiedUrl={null} />);
const FAILED_NOTICE = 'Latest deploy failed. Your previous version is still live.';

describe('ProjectTile live state', () => {
  it('keeps the live link when the newest deploy failed, with a notice and the reason', () => {
    renderTile(project(deployment('d2', 'FAILED', { buildStep: 'BUILDING_IMAGE', failureReason: 'npm ERR! missing script' }), live));
    expect(screen.getByRole('link', { name: 'Open project URL' }).getAttribute('href')).toBe(getProjectUrl('shop', 4001));
    expect(screen.getByText(FAILED_NOTICE)).toBeTruthy();
    expect(screen.getByText(/npm ERR! missing script/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View build log' })).toBeTruthy();
    expect(screen.queryByText(/No link yet/)).toBeNull();
    expect(screen.queryByText('Deployment failed')).toBeNull();
  });

  it('says a cancelled deploy left the previous version live', () => {
    renderTile(project(deployment('d2', 'CANCELLED'), live));
    expect(screen.getByRole('link', { name: 'Open project URL' })).toBeTruthy();
    expect(screen.getByText('Latest deploy was cancelled. Your previous version is still live.')).toBeTruthy();
  });

  it('keeps the live link while a redeploy builds', () => {
    renderTile(project(deployment('d2', 'BUILDING', { buildStep: 'CLONING' }), live));
    expect(screen.getByRole('link', { name: 'Open project URL' })).toBeTruthy();
    expect(screen.getByText(/Building – deploying your app/)).toBeTruthy();
  });

  it('has no link when the only deploy failed', () => {
    renderTile(project(deployment('d1', 'FAILED'), null));
    expect(screen.queryByRole('link', { name: 'Open project URL' })).toBeNull();
    expect(screen.getByText('No link yet. Deploy to get your live URL.')).toBeTruthy();
    expect(screen.getByText('Deployment failed')).toBeTruthy();
    expect(screen.queryByText(FAILED_NOTICE)).toBeNull();
  });

  it('shows no notice when the site is stopped, since nothing is served', () => {
    renderTile({ ...project(deployment('d2', 'FAILED'), live), stoppedAt: '2026-11-30T11:00:00.000Z' });
    expect(screen.queryByText(/previous version is still live/)).toBeNull();
  });

  it('shows no notice when the newest deploy is the live one', () => {
    renderTile(project(live, live));
    expect(screen.getByRole('link', { name: 'Open project URL' })).toBeTruthy();
    expect(screen.getByText('Deployed')).toBeTruthy();
    expect(screen.queryByText(/previous version is still live/)).toBeNull();
  });
});
