import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'System' };

export default function AdminSystemLayout({ children }: { children: React.ReactNode }): React.ReactNode {
  return children;
}
