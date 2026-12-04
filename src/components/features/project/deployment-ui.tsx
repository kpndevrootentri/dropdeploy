'use client';

import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { cn, formatDuration, formatStatus } from '@/lib/utils';
import { CheckCircle2, Clock, Hammer, Loader2, Timer, XCircle } from 'lucide-react';

export function StatusIcon({ status }: { status: string }): React.ReactElement {
  switch (status) {
    case 'DEPLOYED':
      return <CheckCircle2 className="h-4 w-4 text-green-500" />;
    case 'FAILED':
      return <XCircle className="h-4 w-4 text-destructive" />;
    case 'DOWN':
      // Only drawn inside the red badge, so it takes the badge's text colour.
      return <XCircle className="h-4 w-4" />;
    case 'BUILDING':
      return <Hammer className="h-4 w-4 text-yellow-500" />;
    case 'QUEUED':
      return <Timer className="h-4 w-4 text-muted-foreground" />;
    default:
      return <Clock className="h-4 w-4 text-muted-foreground" />;
  }
}

export function StatusBadge({ status }: { status: string }): React.ReactElement {
  const variant =
    status === 'DEPLOYED'
      ? 'secondary'
      : status === 'FAILED' || status === 'DOWN'
        ? 'destructive'
        : 'outline';

  return (
    <Badge variant={variant} className="text-xs font-normal">
      <StatusIcon status={status} />
      <span className="ml-1.5">{formatStatus(status)}</span>
    </Badge>
  );
}

const BUILD_STEPS = [
  { key: 'CLONING', label: 'Cloning' },
  { key: 'SCANNING', label: 'Scanning' },
  { key: 'BUILDING_IMAGE', label: 'Building' },
  { key: 'STARTING', label: 'Starting' },
] as const;

export function ElapsedTimer({ since }: { since: string }): React.ReactElement {
  const [elapsed, setElapsed] = useState(() => Date.now() - new Date(since).getTime());

  useEffect(() => {
    const id = setInterval(() => {
      setElapsed(Date.now() - new Date(since).getTime());
    }, 1000);
    return () => clearInterval(id);
  }, [since]);

  return <span className="tabular-nums">{formatDuration(elapsed)}</span>;
}

export function BuildProgress({ currentStep }: { currentStep: string | null }): React.ReactElement {
  const currentIdx = BUILD_STEPS.findIndex((s) => s.key === currentStep);

  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 mt-2">
      {BUILD_STEPS.map((step, i) => {
        const isDone = currentIdx > i;
        const isActive = currentIdx === i;
        return (
          <div key={step.key} className="flex items-center gap-1.5">
            {i > 0 && (
              <div className={cn('hidden h-px w-4 sm:block', isDone || isActive ? 'bg-yellow-500' : 'bg-muted-foreground/30')} />
            )}
            <div className="flex items-center gap-1">
              {isDone ? (
                <CheckCircle2 className="h-3 w-3 text-green-500" />
              ) : isActive ? (
                <Loader2 className="h-3 w-3 animate-spin text-yellow-500" />
              ) : (
                <div className="h-3 w-3 rounded-full border border-muted-foreground/30" />
              )}
              <span
                className={cn(
                  'text-xs',
                  isActive ? 'text-foreground font-medium' : 'text-muted-foreground'
                )}
              >
                {step.label}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
