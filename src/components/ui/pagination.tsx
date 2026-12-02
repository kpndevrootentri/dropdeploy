import * as React from 'react';
import { Button } from './button';

export interface PaginationProps {
  page: number;
  pageCount: number;
  total: number;
  pageSize: number;
  onPageChange: (page: number) => void;
}

/** "Showing 26-50 of 312" with Previous / Next. Takes usePaginatedList's result as is: <Pagination {...list} onPageChange={list.setPage} />. */
export function Pagination({ page: askedPage, pageCount, total, pageSize, onPageChange }: PaginationProps): React.ReactElement {
  // A hand-typed ?page=99, or the hop to the last page, can ask past the end: show the last page instead.
  const page = Math.min(askedPage, pageCount);
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, total);
  return (
    <nav aria-label="Pagination" className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
      <p>{total > 0 ? `Showing ${first}-${last} of ${total}` : 'No results'}</p>
      {pageCount > 1 && (
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
            Previous
          </Button>
          <span>
            Page {page} of {pageCount}
          </span>
          <Button variant="outline" size="sm" disabled={page >= pageCount} onClick={() => onPageChange(page + 1)}>
            Next
          </Button>
        </div>
      )}
    </nav>
  );
}
