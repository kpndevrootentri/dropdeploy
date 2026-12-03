import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Your batches' };

export default function BatchesLayout({ children }: { children: React.ReactNode }): React.ReactNode {
  return children;
}
