'use client';

import { useCallback, useRef, useState } from 'react';
import { Input, CODE_FIELD_PROPS } from '@/components/ui/input';
import { apiRequest } from '@/lib/api-request';
import { cn } from '@/lib/utils';
import { BRANCH_PAGE_SIZE, MAX_BRANCH_PAGES, type RepoBranches } from '@/lib/providers/branches';

const OTHER = ' other'; // no branch name can contain a space

/** Loads a repo URL's branches; `url` is the one they belong to. A reply for a URL that has since changed is dropped. */
export function useRepoBranches(): {
  branches: string[];
  url: string;
  loading: boolean;
  load: (repoUrl: string) => Promise<RepoBranches | null>;
} {
  const [state, setState] = useState<{ branches: string[]; url: string; loading: boolean }>({ branches: [], url: '', loading: false });
  const latest = useRef('');

  const load = useCallback(async (repoUrl: string): Promise<RepoBranches | null> => {
    latest.current = repoUrl;
    setState({ branches: [], url: repoUrl, loading: repoUrl !== '' });
    if (!repoUrl) return null;
    let data: RepoBranches | null = null;
    try {
      data = await apiRequest<RepoBranches>('/api/git-providers/branches', { method: 'POST', body: { repoUrl } });
    } catch {
      // The field stays a text input. A refused token also refuses the framework detection that follows, which offers Reconnect.
    }
    if (latest.current !== repoUrl) return null;
    const branches = Array.isArray(data?.branches) ? data.branches : [];
    setState({ branches, url: repoUrl, loading: false });
    return branches.length ? data : null;
  }, []);

  return { ...state, load };
}

/** A select of the repo's branches, or a text input when there are none or "Other…" is chosen. */
export function BranchField({ id, value, onChange, branches }: {
  id: string;
  value: string;
  onChange: (branch: string) => void;
  branches: string[];
}): React.ReactElement {
  const [typing, setTyping] = useState(false);

  if (typing || branches.length === 0) {
    return (
      <Input
        id={id}
        {...CODE_FIELD_PROPS}
        autoFocus={typing}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="main"
        maxLength={100}
      />
    );
  }

  const select = (
    <select
      id={id}
      value={value}
      onChange={(e) => (e.target.value === OTHER ? setTyping(true) : onChange(e.target.value))}
      className={cn(
        'flex h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 font-mono text-sm',
        'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
      )}
    >
      {!branches.includes(value) && <option value={value}>{value}</option>}
      {branches.map((name) => <option key={name} value={name}>{name}</option>)}
      <option value={OTHER}>Other…</option>
    </select>
  );
  // The lookup stops after MAX_BRANCH_PAGES, and GitHub may add the default branch on top.
  if (branches.length < MAX_BRANCH_PAGES * BRANCH_PAGE_SIZE) return select;
  return (
    <div className="w-full space-y-1">
      {select}
      <p className="text-xs text-muted-foreground">Showing the first {branches.length} branches. Pick Other… to type another.</p>
    </div>
  );
}
