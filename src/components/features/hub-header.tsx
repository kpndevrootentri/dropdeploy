import Link from 'next/link';
import { Button } from '@/components/ui/button';
import type { Session } from '@/lib/get-session';

interface HubHeaderProps {
  /** Hides the Courses link when there is nothing to show. */
  hasCourses: boolean;
  /** The viewer, shown only to themselves; null offers "Sign in". */
  session: Session | null;
}

/** The header of the public hub pages (/explore and below, /u/<handle>). */
export function HubHeader({ hasCourses, session }: HubHeaderProps): React.ReactElement {
  return (
    <header className="border-b bg-background/80 backdrop-blur-xs sticky top-0 z-10">
      <div className="max-w-5xl mx-auto px-4 py-4 flex items-center justify-between gap-4">
        <Link href="/" className="text-sm font-semibold tracking-tight">
          Entrify
        </Link>
        <div className="flex items-center gap-4 sm:gap-6">
          <nav aria-label="Project Hub" className="flex items-center gap-4 sm:gap-6 text-sm text-muted-foreground">
            <Link href="/explore" className="hover:text-foreground transition-colors">Projects</Link>
            {hasCourses && <Link href="/explore#courses" className="hover:text-foreground transition-colors">Courses</Link>}
          </nav>
          {session ? (
            <Link href="/dashboard" aria-label={`Dashboard, ${session.email.split('@')[0]}`}>
              <div className="flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium hover:bg-muted transition-colors">
                <div className="h-5 w-5 rounded-full bg-primary/20 flex items-center justify-center text-primary font-bold text-xs shrink-0">
                  {session.email[0].toUpperCase()}
                </div>
                <span className="hidden sm:block max-w-[120px] truncate">{session.email.split('@')[0]}</span>
              </div>
            </Link>
          ) : (
            <Button variant="outline" size="sm" asChild>
              <Link href="/login">Sign in</Link>
            </Button>
          )}
        </div>
      </div>
    </header>
  );
}
