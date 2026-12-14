'use client';

import { Suspense, use } from 'react';
import { RecordsTable } from '@/components/features/database/records-table';

export default function CollectionRecordsPage({ params }: { params: Promise<{ name: string }> }): React.ReactElement {
  const { name } = use(params);
  // The records list reads the URL with useSearchParams, which Next requires inside Suspense.
  return (
    <Suspense fallback={<p className="text-sm text-muted-foreground">Loading…</p>}>
      <RecordsTable name={name} />
    </Suspense>
  );
}
