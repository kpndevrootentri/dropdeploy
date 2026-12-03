/**
 * @jest-environment jsdom
 */
import { readFileSync } from 'fs';
import path from 'path';
import { Profiler } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { LandingPage } from '@/components/landing/landing-page';
import { CopyButton, ParallaxGrid } from '@/components/landing/landing-islands';
import { LANDING_FAQ_COUNT } from '@/components/docs/faq-data';

const writeText = jest.fn();

beforeAll(() => {
  // jsdom has no IntersectionObserver or clipboard.
  global.IntersectionObserver = class {
    observe(): void {}
    disconnect(): void {}
  } as unknown as typeof IntersectionObserver;
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});

beforeEach(() => {
  writeText.mockReset().mockResolvedValue(undefined);
});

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

  it('copies the CLI and plugin install commands', async () => {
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
