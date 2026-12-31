import Link from 'next/link';
import type { Metadata } from 'next';
import { Button } from '@/components/ui/button';
import { DocsSearch } from '@/components/docs/docs-search';
import { DocsMobileNav, DocsSidebar } from '@/components/docs/docs-sidebar';
import { MAIN_CONTENT_ID } from '@/lib/main-content';

export const metadata: Metadata = {
  title: 'Docs',
  description: 'Learn how to create, configure, and deploy projects on Entrify.',
};

export default function DocsLayout({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b bg-background/80 backdrop-blur-xs sticky top-0 z-10">
        <div className="max-w-7xl mx-auto px-4 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-6">
            <Link href="/" className="text-sm font-semibold tracking-tight hover:opacity-80 transition-opacity">
              Entrify
            </Link>
            <span className="text-sm text-muted-foreground hidden sm:block">Documentation</span>
          </div>
          {/* One link for everyone keeps /docs static: signed-out visitors are sent to /login and back. */}
          <Button asChild size="sm">
            <Link href="/dashboard">Open dashboard</Link>
          </Button>
        </div>
      </header>

      <div className="max-w-7xl mx-auto px-4 py-10 flex gap-12">
        <aside className="w-52 shrink-0 hidden lg:block">
          <div className="sticky top-20">
            <DocsSearch className="mb-6" />
            <DocsSidebar />
          </div>
        </aside>
        <main id={MAIN_CONTENT_ID} tabIndex={-1} className="flex-1 min-w-0 max-w-3xl scroll-mt-20 focus:outline-hidden">
          <DocsSearch className="mb-3 lg:hidden" />
          <DocsMobileNav />
          {children}
        </main>
      </div>
    </div>
  );
}
