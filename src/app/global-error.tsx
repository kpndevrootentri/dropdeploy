'use client';

import { ErrorPageContent } from '@/lib/error-page';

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
      </head>
      <body>
        <ErrorPageContent
          digits={['5', '0', '0']}
          title="Something went wrong"
          description="This page hit an unexpected error. Please try again."
          actions={
            <button onClick={reset} className="ep-btn ep-btn-primary">
              Try again
            </button>
          }
        />
      </body>
    </html>
  );
}
