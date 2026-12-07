'use client';

import { useId, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, CODE_FIELD_PROPS } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { matchesConfirmWord } from '@/lib/utils';

interface ConfirmDialogProps {
  title: string;
  /** Inline text: it renders inside a paragraph. */
  description: React.ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  /** When set, Confirm stays disabled until this is typed (spaces around it and letter case are ignored). */
  confirmWord?: string;
  /** Extra content between the description and the buttons. */
  children?: React.ReactNode;
  /**
   * Runs on Confirm with what was typed (empty without confirmWord), so a server-side check can see it too.
   * The dialog closes when it resolves; when it throws, the dialog stays open with the message.
   */
  onConfirm: (typed: string) => Promise<void>;
  onClose: () => void;
}

/** A question for the dialog, for a page that keeps the open one in state: Confirm runs onConfirm, whose failure the dialog shows. */
export type ConfirmAsk = Omit<ConfirmDialogProps, 'onClose'>;

/**
 * Asks before an action. Render it only while asking: mounting opens it, so every ask starts with an
 * empty word and no old error. Initial focus lands on Cancel, or on the word field when there is one.
 */
export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  destructive = false,
  confirmWord,
  children,
  onConfirm,
  onClose,
}: ConfirmDialogProps): React.ReactElement {
  const [typed, setTyped] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wordId = useId();
  // No DialogTrigger here, so Radix has nothing to refocus on close: put focus back where it was.
  const returnFocus = useRef<HTMLElement | null>(null);

  const runConfirmed = async (): Promise<void> => {
    setPending(true);
    setError(null);
    try {
      await onConfirm(typed);
      onClose();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Something went wrong');
    } finally {
      setPending(false);
    }
  };

  return (
    // Escape, the X and the overlay are ignored while the action runs, as Cancel is.
    <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
      <DialogContent
        className="sm:max-w-md"
        onOpenAutoFocus={() => { returnFocus.current = document.activeElement as HTMLElement | null; }}
        onCloseAutoFocus={(e) => { e.preventDefault(); returnFocus.current?.focus(); }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
        {confirmWord !== undefined && (
          <div className="space-y-2 pt-3">
            <Label htmlFor={wordId}>
              Type <span className="font-mono font-semibold">{confirmWord}</span> to confirm
            </Label>
            <Input id={wordId} autoComplete="off" {...CODE_FIELD_PROPS} value={typed} disabled={pending} onChange={(e) => setTyped(e.target.value)} />
          </div>
        )}
        {error && <p role="alert" className="pt-3 text-sm text-destructive">{error}</p>}
        <DialogFooter className="pt-4">
          <Button variant="outline" disabled={pending} onClick={onClose}>Cancel</Button>
          <Button
            variant={destructive ? 'destructive' : 'default'}
            disabled={pending || (confirmWord !== undefined && !matchesConfirmWord(typed, confirmWord))}
            onClick={() => void runConfirmed()}
          >
            {pending && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
