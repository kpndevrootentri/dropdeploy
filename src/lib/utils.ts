import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Merges class names with Tailwind conflict resolution (shadcn/ui).
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/**
 * Generates a URL-safe slug from a string.
 */
export function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Formats a byte count as MB, or GB from 1024 MB up; 0 reads as "—".
 */
export function formatBytes(bytes: number): string {
  if (bytes === 0) return '—';
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

/**
 * Sleep for a given number of milliseconds. With a signal, rejects with its reason as soon as it aborts.
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = (): void => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}

/** Whether the visitor asked the OS for reduced motion. Browser only. */
export function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Pulls every email-looking token out of pasted text or a CSV, ignoring headers and names. */
export function extractEmails(text: string): string[] {
  return [...new Set((text.match(/[^\s,;"'<>()]+@[^\s,;"'<>()]+/g) ?? []).map((e) => e.toLowerCase()))];
}

/**
 * Whether a typed confirmation matches its word, ignoring surrounding spaces and letter case
 * (`"  My-Project "` matches `"my-project"`). Blank never matches. Client and server both use it.
 */
export function matchesConfirmWord(typed: string | undefined, word: string): boolean {
  const normalized = (typed ?? '').trim().toLowerCase();
  return normalized !== '' && normalized === word.trim().toLowerCase();
}

/** What a client shows when a request never got an answer (offline, DNS, dropped connection). */
export const NETWORK_ERROR = 'Could not reach Entrify. Check your connection and try again.';

/** "DEPLOYED" → "Deployed", "USER_ROLE_CHANGED" → "User role changed": how an enum value reads in the UI. */
export function formatStatus(status: string): string {
  return status.charAt(0) + status.slice(1).toLowerCase().replace(/_/g, ' ');
}

// A fixed locale so every page reads the same; the time zone is still the runtime's (the server's when rendered there).
const DATE_PARTS: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' };

/** "Dec 3, 2026". */
export function formatDate(value: string | Date): string {
  return new Date(value).toLocaleDateString('en-US', DATE_PARTS);
}

/** "Dec 3, 2026, 2:05 PM". */
export function formatDateTime(value: string | Date): string {
  return new Date(value).toLocaleString('en-US', { ...DATE_PARTS, hour: 'numeric', minute: '2-digit' });
}

/** "just now", "5m ago", "3h ago", "2d ago", "4mo ago", "1y ago". Pass `now` from a ticking clock to keep it current. */
export function formatRelative(value: string | Date, now: number = Date.now()): string {
  // A timestamp slightly ahead of this clock (server/client skew) reads as "just now", not negative.
  const sec = Math.max(0, Math.floor((now - new Date(value).getTime()) / 1000));
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  const mo = Math.floor(day / 30);
  if (mo < 12) return `${mo}mo ago`;
  return `${Math.floor(mo / 12)}y ago`;
}

/** "45s", "3m 12s": a build or elapsed time in milliseconds. */
export function formatDuration(ms: number): string {
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const remainSec = sec % 60;
  return `${min}m ${remainSec}s`;
}

/** "2026-12-03" → "Dec 3": a chart day label. */
export function formatShortDate(dateStr: string): string {
  const d = new Date(dateStr + 'T12:00:00'); // noon to avoid UTC-offset day-shift
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** "3d", "5h", "12m": how long something has been up, never under 1m. */
export function formatLiveDuration(ms: number): string {
  const days = Math.floor(ms / (24 * 60 * 60 * 1000));
  if (days > 0) return `${days}d`;
  const hours = Math.floor(ms / (60 * 60 * 1000));
  if (hours > 0) return `${hours}h`;
  const minutes = Math.floor(ms / (60 * 1000));
  return `${Math.max(minutes, 1)}m`;
}
