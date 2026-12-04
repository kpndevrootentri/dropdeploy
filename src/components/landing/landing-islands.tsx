'use client';

// The landing page's only interactive parts; everything else renders on the server.
import { useEffect, useRef } from 'react';
import { Check, Copy } from 'lucide-react';
import { useCopyFeedback } from '@/components/ui/copy-value';
import { prefersReducedMotion } from '@/lib/utils';

const COPIED_FEEDBACK_MS = 2000;
const PARALLAX_FACTOR = 0.2;

/**
 * Fades and slides its children in the first time they scroll into view; `delay` is in ms.
 * Renders visible, so the page reads without JavaScript; after mount it hides only a section
 * that is still below the fold, and never when the visitor asks for reduced motion.
 */
export function AnimatedSection({
  children,
  className,
  delay = 0,
}: {
  children: React.ReactNode;
  className?: string;
  delay?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    // Already on screen (or scrolled past): hiding it now would flash, so it stays.
    if (!el || el.getBoundingClientRect().top < window.innerHeight) return;
    if (prefersReducedMotion()) return;

    // Written to the DOM, like ParallaxGrid, so React never re-renders the section.
    el.style.opacity = '0';
    el.style.transform = 'translateY(28px)';
    el.style.transition = `opacity 0.55s ease ${delay}ms, transform 0.55s ease ${delay}ms`;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        el.style.opacity = '';
        el.style.transform = '';
        observer.disconnect();
      },
      { threshold: 0.12 }
    );
    observer.observe(el);
    // Unhide too, so a re-run that skips the observer cannot leave the section invisible.
    return () => {
      observer.disconnect();
      el.style.opacity = '';
      el.style.transform = '';
    };
  }, [delay]);

  return <div ref={ref} className={className}>{children}</div>;
}

const COPY_ICON_CLASSES = {
  sm: {
    check: 'h-3 w-3 text-green-500 shrink-0',
    copy: 'h-3 w-3 text-muted-foreground/40 group-hover:text-muted-foreground shrink-0 transition-colors',
  },
  md: {
    check: 'h-3.5 w-3.5 text-green-500 shrink-0',
    copy: 'h-3.5 w-3.5 text-muted-foreground/50 group-hover:text-muted-foreground shrink-0 transition-colors',
  },
};

/** Copies `text` on click and swaps its copy icon for a check for a moment. */
export function CopyButton({
  text,
  label,
  className,
  iconSize = 'md',
  children,
}: {
  text: string;
  label: string;
  className: string;
  iconSize?: keyof typeof COPY_ICON_CLASSES;
  children: React.ReactNode;
}) {
  const { copied, copy } = useCopyFeedback(text, COPIED_FEEDBACK_MS);

  const icons = COPY_ICON_CLASSES[iconSize];
  return (
    <>
      <button type="button" onClick={copy} className={className} aria-label={label}>
        {children}
        {copied
          ? <Check className={icons.check} aria-hidden="true" />
          : <Copy className={icons.copy} aria-hidden="true" />
        }
      </button>
      {/* Always mounted so screen readers announce the text change. */}
      <span role="status" className="sr-only">{copied ? 'Copied' : ''}</span>
    </>
  );
}

/** The hero's faint background grid, drifting with scroll unless the visitor asks for reduced motion. Writes the DOM directly so scrolling never re-renders React. */
export function ParallaxGrid() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (prefersReducedMotion()) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      if (ref.current) ref.current.style.transform = `translateY(${window.scrollY * PARALLAX_FACTOR}px)`;
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    // The page can open already scrolled (reload, back navigation).
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div
      ref={ref}
      className="absolute inset-0 opacity-[0.035] dark:opacity-[0.07] pointer-events-none"
      style={{ transform: 'translateY(0px)' }}
      aria-hidden="true"
    >
      <div
        className="absolute inset-0"
        style={{
          backgroundImage:
            'linear-gradient(rgba(59,130,246,0.6) 1px, transparent 1px), linear-gradient(90deg, rgba(59,130,246,0.6) 1px, transparent 1px)',
          backgroundSize: '64px 64px',
        }}
      />
    </div>
  );
}
