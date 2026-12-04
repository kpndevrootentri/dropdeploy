'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { GraduationCap } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { apiRequest } from '@/lib/api-request';

interface AddToBatchCardProps {
  projectId: string;
  cohortId: string | null;
  onAdded: () => void;
}

interface Membership {
  role: 'STUDENT' | 'MENTOR';
  cohort: { id: string; name: string };
}

/**
 * Lets a student put an older project in their batch. Shows a short note once the project is
 * in a batch, and nothing for anyone who isn't an active student.
 */
export function AddToBatchCard({ projectId, cohortId, onAdded }: AddToBatchCardProps): React.ReactElement | null {
  const [batch, setBatch] = useState<{ id: string; name: string } | null>(null);
  const [asking, setAsking] = useState(false);
  // Set on success, so a stale poll that still says cohortId: null can't bring the button back.
  const [added, setAdded] = useState(false);
  const inBatch = cohortId !== null || added;

  useEffect(() => {
    if (cohortId !== null) return;
    let ignore = false;
    apiRequest<Membership[]>('/api/cohorts')
      // Newest-joined first, so the first STUDENT row is the batch the server will pick.
      .then((memberships) => {
        if (!ignore) setBatch(memberships.find((m) => m.role === 'STUDENT')?.cohort ?? null);
      })
      .catch(() => { /* no batch information: the card stays hidden */ });
    return () => { ignore = true; };
  }, [cohortId]);

  if (inBatch) {
    return (
      <Card>
        <CardHeader>
          <CardTitle as="h2" className="flex items-center gap-2 text-base"><GraduationCap className="h-4 w-4" aria-hidden />Batch</CardTitle>
          <CardDescription>In a batch: its mentors can see this project.</CardDescription>
        </CardHeader>
      </Card>
    );
  }
  if (!batch) return null;

  // A failure throws, so the dialog stays open and shows it.
  const add = async (): Promise<void> => {
    const result = await apiRequest<{ name: string }>(`/api/projects/${projectId}/cohort`, { method: 'POST', body: { cohortId: batch.id } });
    toast.success(`Added to ${result.name}`);
    setAdded(true);
    onAdded();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="flex items-center gap-2 text-base"><GraduationCap className="h-4 w-4" aria-hidden />Batch</CardTitle>
        <CardDescription>Made this before you joined {batch.name}? Add it so your mentors can see it.</CardDescription>
      </CardHeader>
      <CardContent>
        <Button variant="outline" onClick={() => setAsking(true)}>Add to {batch.name}</Button>
      </CardContent>
      {asking && (
        <ConfirmDialog
          title={`Add this project to ${batch.name}?`}
          description={`Current and future mentors of ${batch.name} can open this project's private site and read its build logs, including builds from before today. This stays if you leave the batch. Only an admin can undo it.`}
          confirmLabel={`Add to ${batch.name}`}
          onConfirm={add}
          onClose={() => setAsking(false)}
        />
      )}
    </Card>
  );
}
