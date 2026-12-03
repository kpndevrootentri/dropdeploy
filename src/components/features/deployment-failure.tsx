import { cn } from '@/lib/utils';

/** The worker's buildStep values, as what it was doing when a deployment stopped. */
const STEP_TEXT: Record<string, string> = {
  CLONING: 'getting the code',
  SCANNING: 'checking packages',
  BUILDING_IMAGE: 'building',
  EXTRACTING: 'publishing the static files',
  STARTING: 'starting the app',
};

/** Why a FAILED deployment failed: the step it stopped at and a short reason. Renders nothing when neither is known. */
export function DeploymentFailure({ buildStep, failureReason, className }: {
  buildStep: string | null;
  failureReason?: string | null;
  className?: string;
}): React.ReactElement | null {
  if (!buildStep && !failureReason) return null;
  const step = buildStep ? STEP_TEXT[buildStep] ?? buildStep.toLowerCase() : null;
  return (
    <p className={cn('text-xs text-destructive break-words line-clamp-3', className)} title={failureReason ?? undefined}>
      <span className="font-medium">{step ? `Failed while ${step}` : 'Failed'}</span>
      {failureReason && `: ${failureReason}`}
    </p>
  );
}

/** Whether the site serves a deployment older than the latest one. */
export function isOlderVersionLive(
  latest: { id: string } | undefined,
  live: { id: string } | null | undefined,
  stoppedAt: string | null | undefined,
): boolean {
  // A stopped site keeps its live row but the proxy does not serve it.
  return !stoppedAt && !!latest && !!live && latest.id !== live.id;
}

/** Says the older version still serves when the newest deploy failed or was cancelled; null otherwise. */
export function previousVersionNotice(
  latest: { id: string; status: string } | undefined,
  live: { id: string } | null | undefined,
  stoppedAt: string | null | undefined,
): string | null {
  if (!latest || !isOlderVersionLive(latest, live, stoppedAt)) return null;
  if (latest.status === 'FAILED') return 'Latest deploy failed. Your previous version is still live.';
  if (latest.status === 'CANCELLED') return 'Latest deploy was cancelled. Your previous version is still live.';
  return null;
}
