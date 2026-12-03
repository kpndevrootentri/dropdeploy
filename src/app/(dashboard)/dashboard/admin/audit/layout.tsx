import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Audit log' };

export default function AdminAuditLayout({ children }: { children: React.ReactNode }): React.ReactNode {
  return children;
}
