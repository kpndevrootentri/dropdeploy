'use client';

import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useCopyFeedback } from '@/components/ui/copy-value';

/** A code sample with a copy button. */
export function CodeBlock({ code, label }: { code: string; label: string }): React.ReactElement {
  const { copied, copy } = useCopyFeedback(code);
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 pr-12 text-xs" aria-label={label}>
        <code>{code}</code>
      </pre>
      <Button
        variant="ghost"
        size="icon-xs"
        className="absolute right-2 top-2"
        aria-label={copied ? 'Copied' : `Copy ${label}`}
        onClick={() => void copy()}
      >
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
      </Button>
    </div>
  );
}
