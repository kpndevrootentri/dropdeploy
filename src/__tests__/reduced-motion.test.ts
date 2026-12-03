import { readFileSync } from 'fs';
import path from 'path';
import { ERROR_PAGE_CSS } from '@/lib/error-page';

const REDUCED_MOTION = '@media (prefers-reduced-motion: reduce)';

describe('reduced motion', () => {
  it('stops the error page orbs and digits', () => {
    expect(ERROR_PAGE_CSS).toContain(`${REDUCED_MOTION} {\n    .ep-orb, .ep-d { animation: none; }`);
  });

  it('cuts animations and transitions app-wide but keeps spinners turning', () => {
    const css = readFileSync(path.join(__dirname, '../app/globals.css'), 'utf8');
    const rule = css.slice(css.indexOf(REDUCED_MOTION));
    expect(rule).toContain('*:not(.animate-spin)');
    expect(rule).toContain('animation-duration: 0.01ms !important');
    expect(rule).toContain('animation-iteration-count: 1 !important');
    expect(rule).toContain('transition-duration: 0.01ms !important');
    expect(rule).toContain('scroll-behavior: auto !important');
  });
});
