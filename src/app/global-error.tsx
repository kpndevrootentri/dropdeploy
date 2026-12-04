'use client';

import { ERROR_PAGE_CSS } from '@/lib/error-page';

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}): React.ReactElement {
  return (
    <html lang="en">
      <head>
        <meta charSet="UTF-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <title>Something went wrong</title>
        <style dangerouslySetInnerHTML={{ __html: ERROR_PAGE_CSS }} />
      </head>
      <body>
        <div className="ep-root">
          <div className="ep-orb ep-orb-1" />
          <div className="ep-orb ep-orb-2" />
          <div className="ep-orb ep-orb-3" />
          <div className="ep-digits">
            <span className="ep-d">5</span>
            <span className="ep-d">0</span>
            <span className="ep-d">0</span>
          </div>
          <div className="ep-label">
            <h2>Something went wrong</h2>
            <div className="ep-divider" />
            <p>This page hit an unexpected error. Please try again.</p>
            <div className="ep-actions">
              <button onClick={reset} className="ep-btn ep-btn-primary">
                Try again
              </button>
            </div>
          </div>
        </div>
      </body>
    </html>
  );
}
