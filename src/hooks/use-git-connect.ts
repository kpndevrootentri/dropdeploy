'use client';

import { useEffect, useRef, useState } from 'react';
import type { GitSource } from '@/lib/git-url';

const POPUP_WIDTH = 600;
const POPUP_HEIGHT = 700;

export interface GitConnect {
  /** The provider whose sign-in popup is open. */
  connecting: GitSource | null;
  error: string | null;
  setError: (error: string | null) => void;
  /** Opens the provider's sign-in popup. Call it from a click, or the browser blocks the popup. */
  connect: (provider: GitSource) => void;
}

/**
 * The GitHub/GitLab sign-in popup flow. `onConnected` runs when the popup reports success,
 * `onClosed` when it is closed without reporting. Pass stable callbacks (useCallback).
 */
export function useGitConnect(onConnected: (provider: GitSource) => void, onClosed?: () => void): GitConnect {
  const [connecting, setConnecting] = useState<GitSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const popupRef = useRef<Window | null>(null);

  useEffect(() => {
    const handler = (event: MessageEvent): void => {
      // Only the popup this instance opened: the picker and the form around it each run this hook.
      if (event.origin !== window.location.origin || !popupRef.current || event.source !== popupRef.current) return;
      const msg = event.data as { type?: string; provider?: GitSource; error?: string } | null;
      if (msg?.type === 'oauth_success' && msg.provider) {
        popupRef.current = null;
        setConnecting(null);
        setError(null);
        if (pollRef.current) clearInterval(pollRef.current);
        onConnected(msg.provider);
      } else if (msg?.type === 'oauth_error') {
        popupRef.current = null;
        setConnecting(null);
        setError(msg.error ?? 'Failed to connect account');
        if (pollRef.current) clearInterval(pollRef.current);
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [onConnected]);

  useEffect(() => () => {
    if (pollRef.current) clearInterval(pollRef.current);
  }, []);

  const connect = (provider: GitSource): void => {
    setError(null);
    setConnecting(provider);
    const left = window.screenX + (window.outerWidth - POPUP_WIDTH) / 2;
    const top = window.screenY + (window.outerHeight - POPUP_HEIGHT) / 2;
    const popup = window.open(
      `/api/auth/${provider.toLowerCase()}/connect?popup=1`,
      `connect_${provider}`,
      `width=${POPUP_WIDTH},height=${POPUP_HEIGHT},left=${left},top=${top}`,
    );
    if (!popup) {
      setConnecting(null);
      setError('Your browser blocked the sign-in window. Allow pop-ups for this site and try again.');
      return;
    }
    popupRef.current = popup;
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = setInterval(() => {
      if (popup.closed) {
        clearInterval(pollRef.current!);
        setConnecting(null);
        onClosed?.();
      }
    }, 500);
  };

  return { connecting, error, setError, connect };
}
