/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { getSessionFromCookies } from '@/lib/get-session';
import DocsLayout from '@/app/docs/layout';

jest.mock('next/navigation', () => ({ usePathname: () => '/docs/getting-started', useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/lib/get-session', () => ({ getSessionFromCookies: jest.fn() }));

describe('DocsLayout', () => {
  it('shows one dashboard link without reading the session, so /docs can be static', () => {
    render(DocsLayout({ children: <p>Body</p> }));

    expect(screen.getByRole('link', { name: 'Open dashboard' }).getAttribute('href')).toBe('/dashboard');
    expect(screen.queryByRole('button')).toBeNull();
    screen.getByText('Body');
    expect(getSessionFromCookies).not.toHaveBeenCalled();
  });
});
