'use client';

import { Button } from '@/components/ui/button';

function ReloadPrompt(): React.ReactElement {
  return (
    <div role="alert" className="flex flex-col items-center gap-3 py-8 text-center text-sm text-muted-foreground">
      <p>This part of the page could not load. Reload to get the latest version.</p>
      <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
        Reload
      </Button>
    </div>
  );
}

/**
 * For a `next/dynamic` loader: `.catch(chunkErrorFallback)`. A page opened before a
 * release can ask for a chunk the new build no longer has. Only the part that failed
 * shows a Reload button, so input typed elsewhere on the page can still be saved first.
 */
export function chunkErrorFallback(error: unknown): () => React.ReactElement {
  console.error(error);
  return ReloadPrompt;
}
