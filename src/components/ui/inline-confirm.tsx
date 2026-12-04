'use client';

import { useState } from 'react';
import { Slot } from '@radix-ui/react-slot';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface InlineConfirmProps {
  /** The first-step button. Clicking it swaps in the question (its own onClick still runs). */
  children: React.ReactElement;
  /** Shown in place of the button, e.g. "Delete it?". */
  question: string;
  /** Text of the button that runs the action, e.g. "Yes, delete". */
  confirmLabel: string;
  /** Its accessible name when a list needs the row named, e.g. "Yes, delete API_KEY". */
  confirmAriaLabel?: string;
  /** Its accessible name while the action runs and it shows a spinner, e.g. "Deleting". */
  pendingLabel: string;
  disabled?: boolean;
  /**
   * Runs the action. Resolve `true` to show the first button again. Otherwise the question stays up:
   * a removed row goes away anyway (so resolve only once the reloaded list is in, or Yes works twice),
   * and a failed action can be retried after its error is read.
   * It must not reject: show the error yourself and resolve.
   */
  onConfirm: () => Promise<boolean | void>;
}

/** A row's two-step destructive action: the first click asks, Yes runs it, Keep backs out. */
export function InlineConfirm({
  children,
  question,
  confirmLabel,
  confirmAriaLabel,
  pendingLabel,
  disabled = false,
  onConfirm,
}: InlineConfirmProps): React.ReactElement {
  const [asking, setAsking] = useState(false);
  const [pending, setPending] = useState(false);
  // Once the question has shown, the first button takes focus back when it returns (never on page load).
  const [asked, setAsked] = useState(false);

  if (!asking) return <Slot autoFocus={asked} onClick={() => { setAsking(true); setAsked(true); }}>{children}</Slot>;

  const runConfirmed = async (): Promise<void> => {
    setPending(true);
    try {
      if ((await onConfirm()) === true) setAsking(false);
    } finally {
      setPending(false);
    }
  };

  return (
    <span role="group" aria-label={question} className="flex flex-wrap items-center justify-end gap-4">
      <span className="text-[11px] text-muted-foreground">{question}</span>
      <Button
        variant="ghost"
        size="xs"
        className="text-destructive hover:text-destructive"
        disabled={pending || disabled}
        aria-label={pending ? pendingLabel : confirmAriaLabel}
        onClick={() => void runConfirmed()}
      >
        {pending ? <Loader2 className="h-3 w-3 animate-spin" /> : confirmLabel}
      </Button>
      <Button
        variant="ghost"
        size="xs"
        // The button that had focus is gone; land on the safe choice.
        autoFocus
        disabled={pending}
        onClick={() => setAsking(false)}
      >
        Keep
      </Button>
    </span>
  );
}
