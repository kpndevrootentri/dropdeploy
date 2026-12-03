import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Showcase' };

export default function AdminShowcaseLayout({ children }: { children: React.ReactNode }): React.ReactNode {
  return children;
}
