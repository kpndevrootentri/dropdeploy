/**
 * @jest-environment jsdom
 */
import { readFileSync } from 'fs';
import path from 'path';
import { Profiler } from 'react';
import { renderToString } from 'react-dom/server';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { LandingPage } from '@/components/landing/landing-page';
import { AnimatedSection, CopyButton, ParallaxGrid } from '@/components/landing/landing-islands';
import { LANDING_FAQ_COUNT } from '@/components/docs/faq-data';
import { CLAUDE_MCP_ADD_COMMAND } from '@/components/docs/docs-ui';

const writeText = jest.fn();
const disconnect = jest.fn();
let observerCallback: IntersectionObserverCallback | undefined;

beforeAll(() => {
  // jsdom has no IntersectionObserver, matchMedia or clipboard.
  global.IntersectionObserver = class {
    constructor(callback: IntersectionObserverCallback) {
      observerCallback = callback;
    }
    observe(): void {}
    disconnect = disconnect;
  } as unknown as typeof IntersectionObserver;
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});

beforeEach(() => {
  writeText.mockReset().mockResolvedValue(undefined);
  disconnect.mockReset();
  observerCallback = undefined;
  prefersReducedMotion(false);
});

function prefersReducedMotion(matches: boolean): void {
  window.matchMedia = jest.fn().mockReturnValue({ matches }) as unknown as typeof window.matchMedia;
}

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
});

function simulateScroll(y: number): void {
  Object.defineProperty(window, 'scrollY', { value: y, configurable: true });
  window.dispatchEvent(new Event('scroll'));
}

describe('LandingPage', () => {
  it('is a server component, with its hooks kept in the islands file', () => {
    const dir = path.join(__dirname, '../components/landing');
    expect(readFileSync(path.join(dir, 'landing-page.tsx'), 'utf8')).not.toMatch(/['"]use client['"]/);
    expect(readFileSync(path.join(dir, 'landing-islands.tsx'), 'utf8')).toMatch(/^'use client';/);
  });

  it('renders the key headings, links and FAQ', () => {
    render(<LandingPage />);

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Your project, live on the internet.');
    for (const name of [
      'Built for builders, not DevOps engineers.',
      'Everything you need to go from idea to live.',
      'Deploy without leaving your terminal.',
      'Ask your AI assistant to publish a page.',
      'Questions, answered.',
      'Ready to share your project with the world?',
    ]) {
      expect(screen.getByRole('heading', { level: 2, name })).toBeTruthy();
    }

    expect(screen.getByRole('link', { name: 'Log in' }).getAttribute('href')).toBe('/login');
    const getStarted = screen.getAllByRole('link', { name: 'Get Started Free' });
    expect(getStarted).toHaveLength(2);
    getStarted.forEach((link) => expect(link.getAttribute('href')).toBe('/login'));
    expect(screen.getAllByRole('link', { name: 'Docs' })[0].getAttribute('href')).toBe('/docs');
    expect(screen.getByRole('link', { name: /Browse Explore/ }).getAttribute('href')).toBe('/explore');
    expect(document.querySelectorAll('#faq details')).toHaveLength(LANDING_FAQ_COUNT);
  });

  it('puts the content between the navbar and footer in the skip link target, and has no dead links', () => {
    render(<LandingPage />);

    const main = screen.getByRole('main');
    expect(main.id).toBe('main-content');
    expect(main.getAttribute('tabindex')).toBe('-1');
    expect(main.contains(screen.getByRole('heading', { level: 1 }))).toBe(true);
    expect(main.contains(screen.getByRole('navigation', { name: 'Main navigation' }))).toBe(false);
    expect(main.contains(screen.getByRole('contentinfo'))).toBe(false);
    expect(document.querySelectorAll('a[href="#"]')).toHaveLength(0);
    for (const anchor of document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')) {
      expect(document.getElementById(anchor.hash.slice(1))).not.toBeNull();
    }
  });

  it('links the CLI and MCP setups to their docs', () => {
    render(<LandingPage />);

    expect(screen.getByRole('link', { name: 'or via CLI' }).getAttribute('href')).toBe('/docs/cli');
    expect(screen.getByRole('link', { name: 'CLI reference' }).getAttribute('href')).toBe('/docs/cli');
    expect(screen.getByRole('link', { name: 'MCP server guide' }).getAttribute('href')).toBe('/docs/mcp');
    expect(screen.getByRole('link', { name: 'MCP server' }).getAttribute('href')).toBe('/docs/mcp');
    expect(screen.getByRole('link', { name: 'MCP' }).getAttribute('href')).toBe('#mcp');
    expect(document.getElementById('cli')?.textContent).toContain('entrify upload ./site');
    expect(document.getElementById('mcp')?.textContent).toContain('npx -y entrify-deploy mcp with your token in ENTRIFY_TOKEN');
  });

  it('copies the CLI, plugin and MCP server commands', async () => {
    render(<LandingPage />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy CLI install command' }));
    });
    expect(writeText).toHaveBeenLastCalledWith('npm install -g entrify-deploy');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy install command' }));
    });
    expect(writeText).toHaveBeenLastCalledWith('npm install -g entrify-deploy');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy the plugin install command' }));
    });
    expect(writeText).toHaveBeenLastCalledWith(
      '/plugin install entrify --marketplace kpndevrootentri/entrify-cli'
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy the Claude Code MCP command' }));
    });
    expect(writeText).toHaveBeenLastCalledWith(CLAUDE_MCP_ADD_COMMAND);
  });
});

describe('AnimatedSection', () => {
  function renderSection(): HTMLElement {
    const { container } = render(<AnimatedSection delay={80}>Hello</AnimatedSection>);
    return container.firstElementChild as HTMLElement;
  }
  const belowTheFold = () =>
    jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 5000 } as DOMRect);
  const reportInView = (isIntersecting: boolean) =>
    act(() => observerCallback!([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver));

  it('is visible in the server HTML, so the page reads without JavaScript', () => {
    expect(renderToString(<AnimatedSection className="c">Hello</AnimatedSection>)).toBe('<div class="c">Hello</div>');
  });

  it('stays visible below the fold when the visitor asks for reduced motion', () => {
    prefersReducedMotion(true);
    belowTheFold();
    const section = renderSection();
    expect(section.style.opacity).toBe('');
    expect(section.style.transform).toBe('');
    expect(observerCallback).toBeUndefined();
  });

  it('leaves a section that is already on screen visible instead of hiding it', () => {
    const section = renderSection();
    expect(section.style.opacity).toBe('');
    expect(observerCallback).toBeUndefined();
  });

  it('hides a section below the fold and fades it in once it scrolls into view', () => {
    belowTheFold();
    const section = renderSection();
    expect(section.style.opacity).toBe('0');
    expect(section.style.transform).toBe('translateY(28px)');
    expect(section.style.transition).toBe('opacity 0.55s ease 80ms, transform 0.55s ease 80ms');

    reportInView(false);
    expect(section.style.opacity).toBe('0');

    reportInView(true);
    expect(section.style.opacity).toBe('');
    expect(section.style.transform).toBe('');
    expect(disconnect).toHaveBeenCalled();
  });

  it('unhides a still-hidden section when the effect re-runs without observing again', () => {
    const rect = belowTheFold();
    const { container, rerender } = render(<AnimatedSection delay={80}>Hello</AnimatedSection>);
    const section = container.firstElementChild as HTMLElement;
    expect(section.style.opacity).toBe('0');

    // Now partly on screen, so the re-run returns early and creates no observer.
    rect.mockReturnValue({ top: 100 } as DOMRect);
    observerCallback = undefined;
    rerender(<AnimatedSection delay={0}>Hello</AnimatedSection>);
    expect(disconnect).toHaveBeenCalled();
    expect(observerCallback).toBeUndefined();
    expect(section.style.opacity).toBe('');
    expect(section.style.transform).toBe('');
  });
});

describe('CopyButton', () => {
  const iconClass = (button: HTMLElement): string => button.querySelector('svg')?.getAttribute('class') ?? '';

  it('shows a check for two seconds after copying', async () => {
    jest.useFakeTimers();
    render(<CopyButton text="npm i x" label="Copy it" className="c">npm i x</CopyButton>);
    const button = screen.getByRole('button', { name: 'Copy it' });
    expect(iconClass(button)).not.toContain('text-green-500');

    await act(async () => {
      fireEvent.click(button);
    });
    expect(writeText).toHaveBeenCalledWith('npm i x');
    expect(iconClass(button)).toContain('text-green-500');
    expect(screen.getByRole('status').textContent).toBe('Copied');

    act(() => {
      jest.advanceTimersByTime(1999);
    });
    expect(iconClass(button)).toContain('text-green-500');
    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(iconClass(button)).not.toContain('text-green-500');
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('stays quiet when the clipboard is unavailable', async () => {
    writeText.mockRejectedValue(new Error('not allowed'));
    render(<CopyButton text="x" label="Copy it" className="c">x</CopyButton>);
    const button = screen.getByRole('button', { name: 'Copy it' });

    await act(async () => {
      fireEvent.click(button);
    });
    expect(iconClass(button)).not.toContain('text-green-500');
  });
});

describe('ParallaxGrid', () => {
  function setup(): { grid: HTMLElement; frames: FrameRequestCallback[]; renders: jest.Mock; unmount: () => void } {
    const frames: FrameRequestCallback[] = [];
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => frames.push(cb));
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    const renders = jest.fn();
    const { container, unmount } = render(
      <Profiler id="grid" onRender={renders}>
        <ParallaxGrid />
      </Profiler>
    );
    return { grid: container.firstElementChild as HTMLElement, frames, renders, unmount };
  }

  it('moves the grid once per frame through the DOM, without re-rendering', () => {
    const { grid, frames, renders } = setup();
    expect(grid.getAttribute('aria-hidden')).toBe('true');
    expect(grid.style.transform).toBe('translateY(0px)');
    const rendersAfterMount = renders.mock.calls.length;
    expect(rendersAfterMount).toBeGreaterThan(0);

    simulateScroll(300);
    simulateScroll(500);
    expect(frames).toHaveLength(1);
    expect(grid.style.transform).toBe('translateY(0px)');

    act(() => frames[0](0));
    expect(grid.style.transform).toBe('translateY(100px)');

    simulateScroll(1000);
    expect(frames).toHaveLength(2);
    act(() => frames[1](0));
    expect(grid.style.transform).toBe('translateY(200px)');
    expect(renders).toHaveBeenCalledTimes(rendersAfterMount);
  });

  it('starts from the current scroll position', () => {
    Object.defineProperty(window, 'scrollY', { value: 250, configurable: true });
    const { grid } = setup();
    expect(grid.style.transform).toBe('translateY(50px)');
  });

  it('stays still when the visitor asks for reduced motion', () => {
    prefersReducedMotion(true);
    const { grid, frames } = setup();
    simulateScroll(500);
    expect(frames).toHaveLength(0);
    expect(grid.style.transform).toBe('translateY(0px)');
  });

  it('stops listening and cancels a pending frame on unmount', () => {
    const { frames, unmount } = setup();
    simulateScroll(100);
    expect(frames).toHaveLength(1);

    unmount();
    expect(window.cancelAnimationFrame).toHaveBeenCalledWith(1);
    simulateScroll(200);
    expect(frames).toHaveLength(1);
  });
});
