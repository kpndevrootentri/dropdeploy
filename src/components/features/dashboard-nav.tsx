'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { toast } from 'sonner';
import { browser } from '@/lib/fetch-or-login';
import { ThemeToggle } from '@/components/theme-toggle';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { getClientSession, type ClientSession } from '@/lib/client-session';
import {
  LogOut,
  Settings,
  ShieldCheck,
  LayoutDashboard,
  ChevronDown,
  User,
  BookOpen,
  Compass,
  GraduationCap,
  Database,
} from 'lucide-react';

function UserAvatar({ email }: { email: string }): React.ReactElement {
  const initials = email.slice(0, 2).toUpperCase();
  return (
    <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary text-[11px] font-bold text-primary-foreground select-none">
      {initials}
    </span>
  );
}

export function DashboardNav(): React.ReactElement {
  const [session, setSession] = useState<ClientSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [loggingOut, setLoggingOut] = useState(false);
  const pathname = usePathname();
  const isAdminRoute = pathname.startsWith('/dashboard/admin');
  const isContributor = session?.role === 'CONTRIBUTOR';

  useEffect(() => {
    // A failed lookup shows the signed-out view; getClientSession drops failures, so the next load tries again.
    getClientSession()
      .then(setSession, () => {})
      .finally(() => setLoading(false));
  }, []);

  const handleLogout = async (): Promise<void> => {
    setLoggingOut(true);
    const res = await fetch('/api/auth/logout', { method: 'POST' }).catch(() => null);
    // Only the logout route clears the httpOnly cookie, and it answers 200. Anything else
    // (offline, a gateway error while the app restarts) left the user signed in.
    if (!res?.ok) {
      toast.error('Could not reach Entrify, so you are still signed in. Check your connection and try again.');
      setLoggingOut(false);
      return;
    }
    // 401s from polls still in flight join this page load, not send the browser to /login.
    browser.leaving = new Promise<never>(() => {});
    // A full page load, not router.push: the client router may still hold a signed-in
    // prefetch of /login (a redirect to /dashboard, e.g. from the home page's links).
    browser.assign('/');
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2">
        <div className="h-7 w-7 rounded-full bg-muted animate-pulse" />
      </div>
    );
  }

  if (!session) {
    return (
      <div className="flex items-center gap-2">
        <ThemeToggle variant="ghost" size="icon" />
        <Button variant="secondary" size="sm" asChild>
          <Link href="/login">Log in</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-1.5">
      <Link
        href="/docs"
        className="hidden sm:flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <BookOpen className="h-3.5 w-3.5" />
        Docs
      </Link>
      {session.database && (
        <Link
          href="/dashboard/database"
          className="hidden sm:flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <Database className="h-3.5 w-3.5" />
          Database
        </Link>
      )}
      <ThemeToggle variant="ghost" size="icon" />

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            data-tour="user_menu"
            aria-label={`Account menu for ${session.email}`}
            className="flex items-center gap-1.5 rounded-md px-2 py-1 text-sm transition-colors hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            <UserAvatar email={session.email} />
            <span className="hidden sm:block max-w-[160px] truncate text-sm text-muted-foreground">
              {session.email}
            </span>
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
          </button>
        </DropdownMenuTrigger>

        <DropdownMenuContent align="end" className="w-56">
          {/* Identity header */}
          <DropdownMenuLabel className="font-normal">
            <div className="flex items-center gap-2.5">
              <UserAvatar email={session.email} />
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold leading-tight">{session.email}</p>
                <p className="text-[11px] text-muted-foreground capitalize">
                  {isContributor ? 'Contributor' : 'User'}
                </p>
              </div>
            </div>
          </DropdownMenuLabel>

          <DropdownMenuSeparator />

          {/* Navigation */}
          <DropdownMenuGroup>
            <DropdownMenuItem asChild>
              <Link href="/dashboard" className="cursor-pointer">
                <LayoutDashboard />
                Dashboard
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link href="/docs" className="cursor-pointer">
                <BookOpen />
                Docs
              </Link>
            </DropdownMenuItem>
            {session.inCohort && (
              <DropdownMenuItem asChild>
                <Link href="/dashboard/batches" className="cursor-pointer">
                  <GraduationCap />
                  Batches
                </Link>
              </DropdownMenuItem>
            )}
            {session.database && (
              <DropdownMenuItem asChild>
                <Link href="/dashboard/database" className="cursor-pointer">
                  <Database />
                  Database
                </Link>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem asChild>
              <Link href="/settings" className="cursor-pointer">
                <Settings />
                Settings
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link href="/dashboard?tour=1" className="cursor-pointer">
                <Compass />
                Take the tour
              </Link>
            </DropdownMenuItem>
          </DropdownMenuGroup>

          {/* Contributor admin toggle */}
          {isContributor && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem asChild>
                  <Link
                    href={isAdminRoute ? '/dashboard' : '/dashboard/admin'}
                    className="cursor-pointer"
                  >
                    <ShieldCheck />
                    {isAdminRoute ? 'Exit Admin Mode' : 'Admin Panel'}
                  </Link>
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </>
          )}

          <DropdownMenuSeparator />

          <DropdownMenuItem
            onClick={handleLogout}
            disabled={loggingOut}
            className="cursor-pointer text-destructive focus:text-destructive"
          >
            <LogOut />
            Log out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
