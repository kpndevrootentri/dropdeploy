'use client';

import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Pagination } from '@/components/ui/pagination';
import { ConfirmDialog, type ConfirmAsk } from '@/components/ui/confirm-dialog';
import { usePaginatedList } from '@/hooks/use-paginated-list';
import { apiRequest } from '@/lib/api-request';
import { formatDate } from '@/lib/utils';
import type { DatabaseAppUser } from '@/types/database.types';

export function AppUsersSection({ handle }: { handle: string }): React.ReactElement {
  const list = usePaginatedList<DatabaseAppUser>('/api/database/users');
  const [ask, setAsk] = useState<ConfirmAsk | null>(null);

  const askDelete = (user: DatabaseAppUser): void =>
    setAsk({
      title: 'Delete this app user?',
      description: <>{user.email} can no longer sign in to your app.</>,
      confirmLabel: 'Delete user',
      destructive: true,
      onConfirm: async () => {
        await apiRequest(`/api/database/users/${encodeURIComponent(user.id)}`, { method: 'DELETE' });
        await list.reload({ silent: true });
      },
    });

  return (
    <section className="space-y-3" aria-labelledby="app-users-heading">
      <div>
        <h2 id="app-users-heading" className="text-base font-semibold">App users</h2>
        <p className="text-sm text-muted-foreground">People who signed up in your app, stored in <code>{handle}_users</code>.</p>
      </div>
      {list.error && <p role="alert" className="text-sm text-destructive">{list.error}</p>}
      <div className="relative overflow-x-auto">
        <table className="w-full text-sm border-collapse">
          <caption className="sr-only">App users</caption>
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th className="pb-2 pr-4">Email</th>
              <th className="pb-2 pr-4">Verified</th>
              <th className="hidden pb-2 pr-4 sm:table-cell">Signed up</th>
              <th className="pb-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((user) => (
              <tr key={user.id} className="border-b">
                <td className="py-2 pr-4 break-all">{user.email}</td>
                <td className="py-2 pr-4">{user.verified ? 'Yes' : 'No'}</td>
                <td className="hidden whitespace-nowrap py-2 pr-4 text-xs sm:table-cell">{formatDate(user.created)}</td>
                <td className="py-2 text-right">
                  <Button variant="ghost" size="icon-xs" aria-label={`Delete ${user.email}`} onClick={() => askDelete(user)}>
                    <Trash2 aria-hidden />
                  </Button>
                </td>
              </tr>
            ))}
            {list.items.length === 0 && !list.loading && (
              <tr>
                <td colSpan={4} className="py-8 text-center text-muted-foreground">No one has signed up yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {list.items.length > 0 && <Pagination {...list} onPageChange={list.setPage} />}
      {ask && <ConfirmDialog {...ask} onClose={() => setAsk(null)} />}
    </section>
  );
}
