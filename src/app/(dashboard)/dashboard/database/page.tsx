'use client';

import { Suspense } from 'react';
import { DatabaseOverview } from '@/components/features/database/database-overview';

export default function DatabasePage(): React.ReactElement {
  // The app users list reads the URL with useSearchParams, which Next requires inside Suspense.
  return (
    <Suspense fallback={<p className="text-sm text-muted-foreground">Loading…</p>}>
      <DatabaseOverview />
    </Suspense>
  );
}
