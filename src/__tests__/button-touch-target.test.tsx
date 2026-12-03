/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { Button } from '@/components/ui/button';
import { ProjectTile, type ProjectItem } from '@/components/features/project-tile';

const classesOf = (el: HTMLElement): string[] => el.className.split(/\s+/);

describe('compact button sizes', () => {
  it('xs keeps a 28px button and pads its tap target with ::after', () => {
    render(<Button size="xs">Retry</Button>);
    const classes = classesOf(screen.getByRole('button', { name: 'Retry' }));
    expect(classes).toEqual(expect.arrayContaining(['relative', 'after:absolute', 'after:-inset-2', 'h-7', 'px-3', 'text-xs']));
    expect(classes).not.toContain('h-10');
  });

  it('icon-xs is a 28px square with the same padded target', () => {
    render(<Button size="icon-xs" aria-label="Copy">x</Button>);
    const classes = classesOf(screen.getByRole('button', { name: 'Copy' }));
    expect(classes).toEqual(expect.arrayContaining(['relative', 'after:absolute', 'after:-inset-2', 'h-7', 'w-7']));
  });

  it('a height override keeps the padded target', () => {
    render(<Button size="icon-xs" className="h-6 w-6" aria-label="Copy">x</Button>);
    const classes = classesOf(screen.getByRole('button', { name: 'Copy' }));
    expect(classes).toEqual(expect.arrayContaining(['h-6', 'w-6', 'relative', 'after:-inset-2']));
    expect(classes).not.toContain('h-7');
  });

  it('passes the padded target to a link through asChild', () => {
    render(<Button size="icon-xs" asChild><a href="https://example.com" aria-label="Open">o</a></Button>);
    expect(classesOf(screen.getByRole('link', { name: 'Open' }))).toEqual(expect.arrayContaining(['relative', 'after:-inset-2']));
  });
});

describe('ProjectTile URL actions', () => {
  const deployed = { id: 'd1', status: 'DEPLOYED', subdomain: 'shop', containerPort: 4001, buildStep: null, createdAt: '2026-11-01T00:00:00.000Z' };
  // Set as both the latest and the live deployment, so the tile shows its URL whichever one it reads.
  const project = {
    id: 'p1', name: 'shop', slug: 'shop', description: null, source: 'GITHUB', type: 'NODEJS', githubUrl: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    deployments: [deployed],
    liveDeployment: deployed,
  } as ProjectItem;

  it('copy and open keep their 24px look, get the padded target, and sit 16px apart', () => {
    render(<ProjectTile project={project} onCopyUrl={jest.fn()} copiedUrl={null} />);
    const copy = screen.getByRole('button', { name: 'Copy project URL' });
    const open = screen.getByRole('link', { name: 'Open project URL' });
    for (const el of [copy, open]) {
      expect(classesOf(el)).toEqual(expect.arrayContaining(['h-6', 'w-6', 'relative', 'after:-inset-2']));
    }
    expect(classesOf(copy.parentElement!)).toContain('gap-4');
  });
});
