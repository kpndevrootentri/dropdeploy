'use client';

import { useCallback, useState } from 'react';
import { fetchOrLogin } from '@/lib/fetch-or-login';
import { NETWORK_ERROR } from '@/lib/utils';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface FetchMutationConfig {
  url: string;
  method: HttpMethod;
  body?: Record<string, unknown> | FormData;
  headers?: Record<string, string>;
}

export interface FetchMutationResult<TData = unknown> {
  /** Execute the request. Returns parsed JSON on success, or null on error. */
  execute: <T = TData>(config: FetchMutationConfig) => Promise<{ data: T } | null>;
  loading: boolean;
  error: string | null;
  data: TData | null;
  /** Clear error and data. */
  reset: () => void;
}

const DEFAULT_ERROR = 'Request failed';

/**
 * Reusable hook for fetch mutations (POST, PUT, PATCH, DELETE).
 * Handles loading state, error from response body, and optional JSON body or FormData.
 * A 401 sends the browser to the login page (see fetchOrLogin), so this is not for credential checks.
 */
export function useFetchMutation<TData = unknown>(): FetchMutationResult<TData> {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<TData | null>(null);

  const execute = useCallback(
    async <T = TData>(config: FetchMutationConfig): Promise<{ data: T } | null> => {
      const { url, method, body } = config;
      // A copy: the caller's object may be reused for other requests.
      const headers = { ...config.headers };
      setError(null);
      setLoading(true);
      try {
        const init: RequestInit = { method };
        if (body !== undefined && body !== null && method !== 'GET') {
          if (body instanceof FormData) {
            init.body = body;
            // Do not set Content-Type for FormData; browser sets it with boundary
          } else {
            init.body = JSON.stringify(body);
            headers['Content-Type'] = headers['Content-Type'] ?? 'application/json';
          }
        }
        if (Object.keys(headers).length > 0) {
          init.headers = headers;
        }
        const res = await fetchOrLogin(url, init);
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          const message = json?.error?.message ?? DEFAULT_ERROR;
          setError(message);
          setLoading(false);
          return null;
        }
        setData(json as TData);
        setLoading(false);
        return { data: json as T };
      } catch {
        setError(NETWORK_ERROR);
        setLoading(false);
        return null;
      }
    },
    []
  );

  const reset = useCallback((): void => {
    setError(null);
    setData(null);
  }, []);

  return { execute, loading, error, data, reset };
}
