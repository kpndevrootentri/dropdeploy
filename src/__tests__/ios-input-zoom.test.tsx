/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { CreateProjectForm } from '@/components/features/create-project-form';
import { ImportEnvFileForm } from '@/components/features/import-env-file-form';
import LoginPage from '@/app/(auth)/login/page';

// The create form and the login page use the app router, which is not mounted in tests.
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

function classes(el: HTMLElement): string[] {
  return el.className.split(/\s+/);
}

function expectCodeLike(el: HTMLElement): void {
  expect(el.getAttribute('autocapitalize')).toBe('none');
  expect(el.getAttribute('autocorrect')).toBe('off');
  expect(el.getAttribute('spellcheck')).toBe('false');
}

describe('form primitives: 16px text on small screens', () => {
  it('Input is text-base below md and text-sm from md up', () => {
    render(<Input aria-label="Name" />);
    const c = classes(screen.getByLabelText('Name'));
    expect(c).toEqual(expect.arrayContaining(['text-base', 'md:text-sm']));
    expect(c).not.toContain('text-sm');
  });

  it('Textarea is text-base below md and text-sm from md up', () => {
    render(<Textarea aria-label="Notes" />);
    const c = classes(screen.getByLabelText('Notes'));
    expect(c).toEqual(expect.arrayContaining(['text-base', 'md:text-sm']));
    expect(c).not.toContain('text-sm');
  });

  it('a desktop-only size override keeps 16px on small screens', () => {
    render(<Textarea aria-label="Emails" className="font-mono md:text-xs" />);
    const c = classes(screen.getByLabelText('Emails'));
    expect(c).toEqual(expect.arrayContaining(['text-base', 'md:text-xs']));
    expect(c).not.toContain('md:text-sm');
  });
});

describe('code-like fields: no auto-capitalise, auto-correct or spell check', () => {
  beforeEach(() => {
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ success: true, data: [] }) })) as unknown as typeof fetch;
  });

  it('project name and branch on the create form', async () => {
    render(<CreateProjectForm />);
    await screen.findByLabelText('Name');
    expectCodeLike(screen.getByLabelText('Name'));
    expectCodeLike(screen.getByLabelText('Branch'));
  });

  it('the .env paste box, at 16px on small screens', () => {
    render(<ImportEnvFileForm projectId="p1" envVars={[]} onSaved={jest.fn()} onClose={jest.fn()} />);
    const box = screen.getByLabelText('Paste a .env file');
    expectCodeLike(box);
    expect(classes(box)).toEqual(expect.arrayContaining(['text-base', 'md:text-xs']));
  });

  it('a revealed login password is not auto-capitalised or auto-corrected', () => {
    render(<LoginPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    const password = screen.getByLabelText('Password');
    expect(password.getAttribute('type')).toBe('text');
    expectCodeLike(password);
  });

  it('the .env form keeps its environment select at 16px on small screens', () => {
    render(<ImportEnvFileForm projectId="p1" envVars={[]} onSaved={jest.fn()} onClose={jest.fn()} />);
    const c = classes(screen.getByLabelText('Environment'));
    expect(c).toEqual(expect.arrayContaining(['text-base', 'md:text-sm']));
    expect(c).not.toContain('text-sm');
  });
});
