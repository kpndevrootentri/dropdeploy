import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { referrerHref } from '@/lib/visitor-info';
import type { BreakdownItem } from './types';

/**
 * A top-10 list as a compact table. Keys come from visitors (paths, referrers, campaign names), so
 * they are rendered as text only; `links` makes http(s) referrers clickable.
 */
export function BreakdownCard({ title, description, unit, items, labels, links = false }: {
  title: string;
  description: string;
  /** Column heading for the counts, e.g. "Views". */
  unit: string;
  items: BreakdownItem[] | undefined;
  /** Display names for known keys; null keys show labels[''] or "Unknown". */
  labels?: Record<string, string>;
  links?: boolean;
}): React.ReactElement {
  const rows = items ?? [];
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle as="h3" className="text-sm">{title}</CardTitle>
        <CardDescription className="text-xs">{description}</CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-xs text-muted-foreground">Nothing in this range.</p>
        ) : (
          <table className="w-full text-xs">
            <thead className="sr-only">
              <tr><th scope="col">{title}</th><th scope="col">{unit}</th></tr>
            </thead>
            <tbody className="divide-y">
              {rows.map(({ key, count }) => {
                const label = key === null ? (labels?.[''] ?? 'Unknown') : (labels?.[key] ?? key);
                const href = links && key ? referrerHref(key) : null;
                return (
                  <tr key={key ?? ''}>
                    <td className="py-1.5 pr-3 max-w-0 w-full truncate" title={label}>
                      {href ? (
                        <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="hover:underline">{label}</a>
                      ) : label}
                    </td>
                    <td className="py-1.5 text-right tabular-nums text-muted-foreground">{count.toLocaleString()}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}
