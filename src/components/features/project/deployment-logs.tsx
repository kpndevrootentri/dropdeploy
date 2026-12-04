'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { fetchOrLogin } from '@/lib/fetch-or-login';
import { emptyBuildLogText } from '@/lib/build-log-retention';
import { loggedChars } from '@/lib/build-log';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { BUILD_POLL_MS, type Deployment } from './types';

const TERMINAL_STATUSES = new Set(['DEPLOYED', 'FAILED', 'CANCELLED']);
const REFRESHING_TEXT = 'Live updates stopped. Refreshing every few seconds.';

export function DeploymentLogs({ deployment, projectId }: { deployment: Deployment; projectId: string }): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<string>('');
  const [loading, setLoading] = useState(false);
  /** Why the log may be missing or stale, shown with Retry. */
  const [logError, setLogError] = useState<string | null>(null);
  /** Bumped by Retry to load the log again. */
  const [attempt, setAttempt] = useState(0);
  const logRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const esRef = useRef<EventSource | null>(null);

  const isTerminal = TERMINAL_STATUSES.has(deployment.status);

  useEffect(() => {
    if (!open) {
      // Clean up SSE on close
      if (esRef.current) {
        esRef.current.close();
        esRef.current = null;
      }
      return;
    }

    let active = true;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    setLines('');
    setLogError(null);
    setLoading(true);

    // The stored log: all of a finished build's, and the fallback when the stream fails,
    // which with `keepRefreshing` reloads until the build ends, a failed load included.
    const loadStored = (keepRefreshing = false): void => {
      fetchOrLogin(`/api/projects/${projectId}/deployments/${deployment.id}/logs`)
        .then(async (res) => {
          const data = await res.json();
          if (!res.ok || !data?.success) throw new Error('log request failed');
          const stored: string = data.data.buildLog ?? '';
          // The stored log can trail the stream by a save or two: keep whichever reaches further, by output position since both can be capped.
          if (!active) return;
          setLines((prev) => (loggedChars(stored) >= loggedChars(prev) ? stored : prev));
          if (!keepRefreshing) return;
          const ended = TERMINAL_STATUSES.has(data.data.status);
          setLogError(ended ? null : REFRESHING_TEXT);
          if (!ended) scheduleRefresh();
        })
        .catch(() => {
          if (!active) return;
          setLogError("Couldn't load the log.");
          // A failed reload is a missed tick: the stream often fails for the same short outage.
          if (keepRefreshing) scheduleRefresh();
        })
        .finally(() => { if (active) setLoading(false); });
    };
    // A hidden tab skips the reload, like the page's poll.
    const scheduleRefresh = (): void => {
      refreshTimer = setTimeout(() => (document.hidden ? scheduleRefresh() : loadStored(true)), BUILD_POLL_MS);
    };

    if (isTerminal) {
      loadStored();
      return () => { active = false; };
    }

    // Active deployment — use SSE
    const es = new EventSource(`/api/projects/${projectId}/deployments/${deployment.id}/logs/stream`);
    esRef.current = es;

    es.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data) as { type: string; log?: string; text?: string };
        if (msg.type === 'existing' && msg.log) {
          setLines(msg.log);
          setLoading(false);
        } else if (msg.type === 'line' && msg.text) {
          setLines((prev) => prev + msg.text);
          setLoading(false);
        } else if (msg.type === 'done') {
          es.close();
          esRef.current = null;
          setLoading(false);
        }
      } catch { /* ignore parse errors */ }
    };

    // Closing stops the browser's own reconnects, so the fallback starts once per open or Retry and then reloads on its own timer.
    es.onerror = () => {
      es.close();
      esRef.current = null;
      // New lines now come every few seconds rather than live; a failed load replaces this until the next one succeeds.
      setLogError(REFRESHING_TEXT);
      loadStored(true);
    };

    return () => {
      active = false;
      clearTimeout(refreshTimer);
      es.close();
      esRef.current = null;
    };
  }, [open, deployment.id, deployment.status, isTerminal, projectId, attempt]);

  // Follow new lines only while the reader is at the bottom, scrolling the log box rather than the page
  useEffect(() => {
    const el = logRef.current;
    if (open && el && followRef.current) el.scrollTop = el.scrollHeight;
  }, [lines, open]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (esRef.current) {
        esRef.current.close();
        esRef.current = null;
      }
    };
  }, []);

  return (
    <div>
      <button
        type="button"
        onClick={() => { followRef.current = true; setOpen((v) => !v); }}
        aria-expanded={open}
        className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors mt-1.5 px-4 pb-2"
      >
        {open ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        {open ? 'Hide logs' : 'View logs'}
      </button>

      {open && (
        <div className="mx-4 mb-3 rounded-md bg-zinc-950 border border-zinc-800 overflow-hidden">
          {logError && (
            <div className="flex items-center gap-4 border-b border-zinc-800 px-3 py-2 text-xs">
              <span role="alert" className="text-red-400">{logError}</span>
              {/* Named apart from the row's Retry, which starts a new build. */}
              <Button size="xs" variant="outline" aria-label="Retry loading the log" onClick={() => setAttempt((n) => n + 1)}>Retry</Button>
            </div>
          )}
          <div
            ref={logRef}
            role="log"
            aria-live="off"
            aria-label="Build log"
            tabIndex={0}
            onScroll={(e) => {
              const el = e.currentTarget;
              followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
            }}
            className="max-h-72 overflow-y-auto p-3 font-mono text-xs leading-relaxed text-zinc-300"
          >
            {loading && lines === '' && (
              <span className="text-zinc-400">Loading logs…</span>
            )}
            {lines === '' && !loading && !logError && (
              <span className="text-zinc-400">
                {isTerminal ? emptyBuildLogText(deployment.completedAt ?? deployment.createdAt) : 'No log output yet.'}
              </span>
            )}
            <pre className="whitespace-pre-wrap break-all">{lines}</pre>
          </div>
        </div>
      )}
    </div>
  );
}
