/**
 * @jest-environment jsdom
 */
import type { Metadata } from 'next';
// Next 16's own (internal) title resolver; titleOf below mirrors its accumulateMetadata loop, so recheck both on a Next upgrade.
import { resolveTitle } from 'next/dist/lib/metadata/resolvers/resolve-title';
import { render, screen, waitFor } from '@testing-library/react';
import { metadata as root } from '@/app/layout';
import { metadata as home } from '@/app/page';
import { metadata as login } from '@/app/(auth)/login/layout';
import { metadata as resetPassword } from '@/app/(auth)/reset-password/layout';
import { metadata as settings } from '@/app/(dashboard)/settings/layout';
import { metadata as project } from '@/app/(dashboard)/projects/[id]/layout';
import { metadata as dashboard } from '@/app/(dashboard)/dashboard/layout';
import { metadata as batches } from '@/app/(dashboard)/dashboard/batches/layout';
import { metadata as batch } from '@/app/(dashboard)/dashboard/batches/[cohortId]/layout';
import { metadata as admin } from '@/app/(dashboard)/dashboard/admin/layout';
import { metadata as adminUsers } from '@/app/(dashboard)/dashboard/admin/users/layout';
import { metadata as adminSettings } from '@/app/(dashboard)/dashboard/admin/settings/layout';
import { metadata as adminBatches } from '@/app/(dashboard)/dashboard/admin/batches/layout';
import { metadata as adminBatch } from '@/app/(dashboard)/dashboard/admin/batches/[cohortId]/layout';
import { metadata as docs } from '@/app/docs/layout';
import ProjectDetailPage from '@/app/(dashboard)/projects/[id]/page';

jest.mock('@/app/globals.css', () => ({}));
jest.mock('next/navigation', () => ({
  useParams: () => ({ id: 'p1' }),
  usePathname: () => '/projects/p1',
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/get-session', () => ({ getSessionFromCookies: jest.fn() }));
jest.mock('sonner', () => ({ toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }) }));

/**
 * The tab title Next renders for a chain of layouts, root first. Next does not apply a leaf layout's template to its own
 * page, and this helper does, so end each chain at a layout (or a page without a title).
 */
function titleOf(...layers: Metadata[]): string {
  let resolved = resolveTitle(undefined, null);
  for (const { title } of layers) if (title !== undefined) resolved = resolveTitle(title, resolved.template);
  return resolved.absolute;
}

describe('page titles', () => {
  it('keeps the marketing title on the landing page', () => {
    expect(titleOf(root, home)).toBe('Entrify — Deploy websites, apps and HTML pages in seconds');
  });

  it('names the auth and signed-in pages', () => {
    expect(titleOf(root, login)).toBe('Log in · Entrify');
    expect(titleOf(root, resetPassword)).toBe('Set your password · Entrify');
    expect(titleOf(root, settings)).toBe('Settings · Entrify');
    expect(titleOf(root, project)).toBe('Project · Entrify');
    expect(titleOf(root, dashboard)).toBe('Dashboard · Entrify');
    expect(titleOf(root, dashboard, batches)).toBe('Your batches · Entrify');
    expect(titleOf(root, dashboard, batches, batch)).toBe('Batch · Entrify');
  });

  it('names the docs without repeating the site name', () => {
    expect(titleOf(root, docs)).toBe('Docs · Entrify');
  });

  it('marks admin pages apart from the user pages of the same name', () => {
    expect(titleOf(root, dashboard, admin)).toBe('Admin · Entrify');
    expect(titleOf(root, dashboard, admin, adminUsers)).toBe('Users · Admin · Entrify');
    expect(titleOf(root, dashboard, admin, adminSettings)).toBe('Settings · Admin · Entrify');
    expect(titleOf(root, dashboard, admin, adminBatches, adminBatch)).toBe('Batch · Admin · Entrify');
  });
});

describe('project page title', () => {
  const data = {
    id: 'p1', name: 'site', cohortId: null, slug: 'site', description: null, source: 'GITHUB', type: 'STATIC',
    githubUrl: 'https://github.com/o/r', branch: 'main', isPrivate: false, useStaticHosting: true, autoDeploy: false,
    createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', previousDeployedCommit: null,
    deployments: [],
  };

  beforeAll(() => {
    global.fetch = jest.fn(async (url: string) => ({
      ok: true,
      json: async () => (url === '/api/projects/p1' ? { success: true, data } : { success: false }),
    })) as unknown as typeof fetch;
  });

  // The metadata title is rendered by React too, so it sits in <head> as a React-owned <title>.
  const metadataTitle = (text: string): React.ReactElement => <title>{text}</title>;

  it('shows the project name in the tab title while open', async () => {
    const { rerender } = render(<>{metadataTitle('Project · Entrify')}<ProjectDetailPage /></>);

    await waitFor(() => expect(document.title).toBe('site · Entrify'));
    rerender(metadataTitle('Project · Entrify'));
    expect(document.title).toBe('Project · Entrify');
  });

  it('keeps the next page title on leaving, even when it matches the project name', async () => {
    const { rerender } = render(<>{metadataTitle('Project · Entrify')}<ProjectDetailPage /></>);

    await waitFor(() => expect(document.title).toBe('site · Entrify'));
    rerender(metadataTitle('site · Entrify'));
    expect(document.title).toBe('site · Entrify');
  });

  it('makes the project name the page h1', async () => {
    render(<ProjectDetailPage />);
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('site');
  });
});
