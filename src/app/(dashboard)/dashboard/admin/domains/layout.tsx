import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Domains' };

export default function AdminDomainsLayout({ children }: { children: React.ReactNode }): React.ReactNode {
  return children;
}
