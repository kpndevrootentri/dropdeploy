'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { GraduationCap } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { apiRequest } from '@/lib/api-request';
import { formatDate } from '@/lib/utils';
import { RolePill, StagePill, batchStage } from '@/components/admin/batch-status';

interface Membership {
  role: 'STUDENT' | 'MENTOR';
  joinedAt: string;
  cohort: { id: string; name: string; program: string; startsAt: string; endsAt: string };
}

export default function MyBatchesPage(): React.ReactElement {
  const [memberships, setMemberships] = useState<Membership[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<Membership[]>('/api/cohorts').then(setMemberships).catch((e: Error) => setError(e.message));
  }, []);

  if (error) return <><h1 className="sr-only">Your batches</h1><p className="text-sm text-destructive" role="alert">{error}</p></>;
  if (!memberships) return <p className="text-sm text-muted-foreground">Loading…</p>;

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Your batches</h1>
        <p className="text-sm text-muted-foreground">Courses you study or mentor on Entrify.</p>
      </div>
      {memberships.length === 0 && (
        <p className="text-sm text-muted-foreground">You are not in a batch. Open the join link from your course to join one.</p>
      )}
      {memberships.map(({ role, cohort }) => (
        <Card key={cohort.id}>
          <CardHeader>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <CardTitle className="text-base flex items-center gap-2">
                <GraduationCap className="h-4 w-4" aria-hidden="true" />
                {cohort.name}
              </CardTitle>
              <div className="flex gap-1.5">
                {/* The list holds current batches only, so none is archived. */}
                <StagePill stage={batchStage({ ...cohort, archivedAt: null })} />
                <RolePill role={role} />
              </div>
            </div>
            <CardDescription>
              {cohort.program} · {formatDate(cohort.startsAt)} – {formatDate(cohort.endsAt)}
            </CardDescription>
          </CardHeader>
          <CardContent className="text-sm">
            {role === 'MENTOR' ? (
              <Link href={`/dashboard/batches/${cohort.id}`} className="underline underline-offset-4">
                Open batch<span className="sr-only"> {cohort.name}</span> →
              </Link>
            ) : (
              <p className="text-muted-foreground">New projects you create are added to this batch, so your mentors can follow your progress.</p>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
