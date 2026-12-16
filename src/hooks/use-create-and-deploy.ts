'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { apiRequest, failureMessage } from '@/lib/api-request';

export interface CreateAndDeploy {
  /** Which step of create-then-deploy the submit button is waiting on. */
  pending: 'create' | 'deploy' | null;
  error: string | null;
  setError: (error: string | null) => void;
  /**
   * Creates the project, starts its first deploy, then opens its deployments.
   * `body` is built inside the try, so a URL sourceOfRepoUrl rejects shows as the form's error.
   */
  createAndDeploy: (body: () => Record<string, unknown>) => Promise<void>;
}

/** The create-project forms' submit: create the project, start its first deploy, open it. */
export function useCreateAndDeploy(onSuccess?: () => void): CreateAndDeploy {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<'create' | 'deploy' | null>(null);
  const mountedRef = useRef(true);
  const router = useRouter();

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const createAndDeploy = async (body: () => Record<string, unknown>): Promise<void> => {
    setPending('create');
    let projectId: string;
    try {
      const created = await apiRequest<{ id: string }>('/api/projects', {
        method: 'POST',
        body: body(),
        fallback: 'Failed to create project',
      });
      projectId = created.id;
    } catch (err) {
      setError(failureMessage(err));
      setPending(null);
      return;
    }

    // The project exists now, so a refused deploy (rate limit, quota, stopped account) is
    // reported on the way to the project page rather than keeping the user in the dialog.
    setPending('deploy');
    const retryHint = 'Press Deploy on the project page to try again.';
    let deployError: string | null = null;
    try {
      await apiRequest(`/api/projects/${projectId}/deploy`, { method: 'POST', fallback: retryHint });
    } catch (err) {
      deployError = failureMessage(err);
    }
    if (deployError) toast.error('Project created, but the deploy did not start', { description: deployError });
    // Closed or left mid-request: don't pull the user back to this project.
    if (mountedRef.current) router.push(`/projects/${projectId}?tab=deployments`);
    onSuccess?.();
  };

  return { pending, error, setError, createAndDeploy };
}
