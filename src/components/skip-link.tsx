'use client';

import { MAIN_CONTENT_ID } from '@/lib/main-content';

export function SkipLink(): React.ReactElement {
  return (
    <a
      href={`#${MAIN_CONTENT_ID}`}
      // Focus instead of following the hash: Next's router ignores Back into a history entry it did not write.
      onClick={(e) => {
        const main = document.getElementById(MAIN_CONTENT_ID);
        if (!main) return;
        main.focus();
        // A <main> without tabIndex={-1} can't take focus, so fall back to the plain hash jump.
        if (document.activeElement === main) e.preventDefault();
      }}
      className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:shadow-md focus:ring-2 focus:ring-ring"
    >
      Skip to main content
    </a>
  );
}
