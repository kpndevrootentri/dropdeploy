'use client';

import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useCopyFeedback } from '@/components/ui/copy-value';

/** "Copy portfolio link" on public pages. */
export function CopyLinkButton({ url, label }: { url: string; label: string }): React.ReactElement {
  const { copied, copy } = useCopyFeedback(url);
  return (
    <Button variant="outline" size="sm" onClick={() => { void copy(); }}>
      {copied ? <Check className="mr-2 h-4 w-4 text-green-600" aria-hidden /> : <Copy className="mr-2 h-4 w-4" aria-hidden />}
      {copied ? 'Copied' : label}
    </Button>
  );
}
