import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Settings' };

export default function AdminSettingsLayout({ children }: { children: React.ReactNode }): React.ReactNode {
  return children;
}
