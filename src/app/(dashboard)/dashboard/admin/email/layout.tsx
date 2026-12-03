import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Email' };

export default function AdminEmailLayout({ children }: { children: React.ReactNode }): React.ReactNode {
  return children;
}
