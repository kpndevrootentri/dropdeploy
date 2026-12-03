import type { Metadata } from 'next';
import { TITLE_SUFFIX } from '@/lib/json-ld';

export const metadata: Metadata = {
  // The template is repeated because Next drops the parent's template below a layout that sets a title.
  title: { default: 'Dashboard', template: `%s${TITLE_SUFFIX}` },
};

export default function DashboardHomeLayout({ children }: { children: React.ReactNode }): React.ReactNode {
  return children;
}
