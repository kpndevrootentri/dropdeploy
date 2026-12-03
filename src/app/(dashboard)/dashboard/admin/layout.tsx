import type { Metadata } from 'next';
import { ADMIN_TITLE_SUFFIX } from '@/lib/json-ld';
import { AdminTabs } from './admin-tabs';

// "Users · Admin · Entrify", so admin tabs read apart from the user's own pages of the same name.
export const metadata: Metadata = { title: { default: 'Admin', template: `%s${ADMIN_TITLE_SUFFIX}` } };

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight">Admin Panel</h1>
        <p className="text-sm text-muted-foreground">Manage users, projects, and system settings.</p>
      </div>

      {/* Tab bar */}
      <AdminTabs />

      {/* Page content */}
      {children}
    </div>
  );
}
