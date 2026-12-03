import type { Metadata } from 'next';
import { TITLE_SUFFIX } from '@/lib/json-ld';

// Differs from the list's title, so opening a batch is announced before its name loads. Absolute because
// the list layout's plain title leaves no template to apply.
export const metadata: Metadata = { title: { absolute: `Batch${TITLE_SUFFIX}` } };

export default function BatchLayout({ children }: { children: React.ReactNode }): React.ReactNode {
  return children;
}
