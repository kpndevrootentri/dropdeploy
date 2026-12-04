/**
 * @jest-environment jsdom
 */
import { renderToString } from 'react-dom/server';
import { fireEvent, render, screen } from '@testing-library/react';
import RootLayout from '@/app/layout';
import DashboardLayout from '@/app/(dashboard)/layout';
import DashboardPage from '@/app/(dashboard)/dashboard/page';
import AdminLayout from '@/app/(dashboard)/dashboard/admin/layout';
import DocsLayout from '@/app/docs/layout';
import AuthLayout from '@/app/(auth)/layout';
import LoginPage from '@/app/(auth)/login/page';
import JoinPage from '@/app/(auth)/join/[code]/page';
import NotFound from '@/app/not-found';
import GlobalError from '@/app/global-error';
import { SkipLink } from '@/components/skip-link';

let pathname = '/dashboard';
jest.mock('@/app/globals.css', () => ({}));
// Client-only providers, kept out of the server render of the root layout.
jest.mock('@/components/theme-provider', () => ({ ThemeProvider: ({ children }: { children: React.ReactNode }) => children }));
jest.mock('@/components/ui/sonner', () => ({ Toaster: () => null }));
jest.mock('next/navigation', () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
// The maintenance banner never resolves, so the server HTML has its Suspense fallback.
jest.mock('next/server', () => ({ connection: () => new Promise(() => {}) }));
jest.mock('@/services/platform-settings/platform-settings.service', () => ({ platformSettingsService: { get: jest.fn() } }));
jest.mock('@/components/features/product-tour', () => ({ ProductTour: () => null }));

beforeAll(() => {
  // Every request stays pending: the pages render their loading state.
  global.fetch = jest.fn(() => new Promise(() => {})) as unknown as typeof fetch;
});

/** The HTML Next sends for a server-rendered tree, before any effect runs. */
function serverDom(element: React.ReactElement): Document {
  return new DOMParser().parseFromString(renderToString(element), 'text/html');
}

function expectSkipTarget(doc: Document = document): void {
  const target = doc.getElementById('main-content');
  expect(target?.tagName).toBe('MAIN');
  expect(target?.getAttribute('tabindex')).toBe('-1');
}

describe('skip link', () => {
  it('is the first focusable element of every page and points at #main-content', () => {
    const doc = serverDom(RootLayout({ children: <button type="button">page</button> }));
    const first = doc.querySelector('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])');

    expect(first?.textContent).toBe('Skip to main content');
    expect(first?.getAttribute('href')).toBe('#main-content');
    expect(first?.className).toMatch(/(^| )sr-only( |$)/);
    expect(first?.className).toContain('focus:not-sr-only');
  });

  it('focuses the main content without adding a history entry', () => {
    render(<><SkipLink /><main id="main-content" tabIndex={-1} /></>);

    // fireEvent returns false when the click's default (the hash navigation) was prevented.
    expect(fireEvent.click(screen.getByRole('link', { name: 'Skip to main content' }))).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });

  it('falls back to the hash jump when the main content cannot take focus', () => {
    render(<><SkipLink /><main id="main-content" /></>);

    expect(fireEvent.click(screen.getByRole('link', { name: 'Skip to main content' }))).toBe(true);
  });
});

describe('dashboard layout', () => {
  it('leaves the logo out of the outline, so the page title is the only h1', () => {
    pathname = '/dashboard';
    const doc = serverDom(DashboardLayout({ children: <DashboardPage /> }));

    expect([...doc.querySelectorAll('h1')].map((h) => h.textContent)).toEqual(['Dashboard']);
    // Section titles sit one level under the page title, with no skipped level.
    expect([...doc.querySelectorAll('h2, h3')].map((h) => `${h.tagName} ${h.textContent}`)).toEqual(['H2 Your projects']);
    expect(doc.querySelector('a[href="/dashboard"] svg[aria-label="Entrify"]')?.closest('h1, h2, h3')).toBeNull();
    expectSkipTarget(doc);
  });

  it('labels the admin tabs as navigation and marks the open tab', () => {
    pathname = '/dashboard/admin/users';
    render(AdminLayout({ children: <h2>Users</h2> }));

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    const nav = screen.getByRole('navigation', { name: 'Admin sections' });
    const current = nav.querySelectorAll('[aria-current="page"]');
    expect(current).toHaveLength(1);
    expect(current[0].textContent).toBe('Users');
    expect(screen.getByRole('link', { name: 'Overview' }).getAttribute('aria-current')).toBeNull();
  });
});

describe('skip link targets', () => {
  it('exists in the docs layout', () => {
    pathname = '/docs';
    render(DocsLayout({ children: <h1>Docs</h1> }));
    expectSkipTarget();
  });

  it('exists on the login page, whose card title is its h1', () => {
    render(AuthLayout({ children: <LoginPage /> }));
    expect(screen.getByRole('heading', { level: 1, name: 'Log in' })).toBeTruthy();
    expectSkipTarget();
  });

  it('exists on the join page while it loads', async () => {
    render(AuthLayout({ children: await JoinPage({ params: Promise.resolve({ code: 'abc' }) }) }));
    expectSkipTarget();
  });

  it('exists on the not-found page, whose title is its h1', () => {
    render(<NotFound />);
    expect(screen.getByRole('heading', { level: 1, name: 'Page Not Found' })).toBeTruthy();
    expectSkipTarget();
  });

  it('exists on the global error page, whose title is its h1', () => {
    const doc = serverDom(GlobalError({ error: new Error('boom'), reset: jest.fn() }));
    expect(doc.querySelector('main#main-content h1')?.textContent).toBe('Something went wrong');
  });
});
