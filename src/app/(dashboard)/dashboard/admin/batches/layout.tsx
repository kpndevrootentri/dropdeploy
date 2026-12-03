import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Batches' };

export default function AdminBatchesLayout({ children }: { children: React.ReactNode }): React.ReactNode {
  return children;
}
