import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Packages' };

export default function AdminPackagesLayout({ children }: { children: React.ReactNode }): React.ReactNode {
  return children;
}
