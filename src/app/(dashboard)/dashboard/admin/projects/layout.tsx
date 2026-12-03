import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Projects' };

export default function AdminProjectsLayout({ children }: { children: React.ReactNode }): React.ReactNode {
  return children;
}
