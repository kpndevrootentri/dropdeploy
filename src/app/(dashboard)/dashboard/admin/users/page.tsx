'use client';

import { Suspense, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Pagination } from '@/components/ui/pagination';
import { Eye, KeyRound, Gauge, ShieldCheck, ShieldOff, Trash2, Loader2, UserX, UserCheck, LogOut, MailPlus } from 'lucide-react';
import { UserBulkQuotaBar, SelectAllCheckbox, RowCheckbox } from '@/components/admin/bulk-actions';
import { usePaginatedList } from '@/hooks/use-paginated-list';
import { cn } from '@/lib/utils';
import {
  CreateUserDialog,
  ImportUsersDialog,
  QuotaDialog,
  ResetPasswordDialog,
  failureMessage,
  inviteUrl,
  issuePasswordLink,
  type IssuedInvite,
} from './user-dialogs';

interface AdminUser {
  id: string;
  email: string;
  name: string | null;
  role: string;
  projectQuota: number;
  domainQuota: number;
  suspendedAt: string | null;
  /** True until they accept their invite (or replace a password an admin set). */
  mustResetPassword: boolean;
  createdAt: string;
  _count: { projects: number; customDomains: number };
}

const LOADING = <p className="text-sm text-muted-foreground">Loading…</p>;

/** A dialog's open flag and the value it was opened with; `key` changes on every open so its form starts fresh. */
function useDialog<T = undefined>(): {
  open: boolean;
  key: number;
  value?: T;
  show: (value?: T) => void;
  setOpen: (open: boolean) => void;
} {
  const [state, setState] = useState<{ open: boolean; key: number; value?: T }>({ open: false, key: 0 });
  return {
    ...state,
    show: (value) => setState((s) => ({ open: true, key: s.key + 1, value })),
    setOpen: (open) => setState((s) => ({ ...s, open })),
  };
}

export default function AdminUsersPage(): React.ReactElement {
  // usePaginatedList reads the URL with useSearchParams, which Next requires inside Suspense.
  return (
    <Suspense fallback={LOADING}>
      <AdminUsers />
    </Suspense>
  );
}

function AdminUsers(): React.ReactElement {
  const list = usePaginatedList<AdminUser>('/api/admin/users', { pageSize: 25 });
  const { items: users, loading, error, reload } = list;
  // Keys of running row actions ("<userId>:<action>"); several rows can run at once.
  const [acting, setActing] = useState<ReadonlySet<string>>(new Set());
  const track = (key: string, running: boolean): void =>
    setActing((cur) => {
      const next = new Set(cur);
      if (running) next.add(key);
      else next.delete(key);
      return next;
    });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const createDialog = useDialog<IssuedInvite>();
  const importDialog = useDialog();
  const resetDialog = useDialog<AdminUser>();
  const quotaDialog = useDialog<AdminUser>();

  // After a change, update the rows in place; row actions await it so their spinner lasts until the fresh rows arrive.
  const refresh = (): Promise<void> => reload({ silent: true });

  // Another page or search shows other rows: drop ticks on rows the admin can no longer see.
  const [selectionView, setSelectionView] = useState(list.viewKey);
  if (list.viewKey !== selectionView) {
    setSelectionView(list.viewKey);
    setSelected(new Set());
  }

  /** Runs a one-click user action after confirmation, then reloads the table. */
  const runUserAction = async ({ key, question, url, init, failMessage = 'Action failed' }: {
    key: string;
    question: string;
    url: string;
    init: RequestInit;
    failMessage?: string;
  }): Promise<void> => {
    if (!confirm(question)) return;
    track(key, true);
    try {
      const res = await fetch(url, init);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        toast.error(body?.error?.message ?? body?.error ?? failMessage);
        return;
      }
      await refresh();
    } catch {
      toast.error('Network error');
    } finally {
      track(key, false);
    }
  };

  const handleChangeRole = (userId: string, currentRole: string): Promise<void> => {
    const newRole = currentRole === 'CONTRIBUTOR' ? 'USER' : 'CONTRIBUTOR';
    return runUserAction({
      key: `${userId}:role`,
      question: `Change role to ${newRole}?`,
      url: `/api/admin/users/${userId}/role`,
      init: { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: newRole }) },
      failMessage: 'Failed to change role',
    });
  };

  const handleDelete = (userId: string, email: string): Promise<void> =>
    runUserAction({
      key: `${userId}:delete`,
      question: `Delete user "${email}"? All their projects will also be deleted.`,
      url: `/api/admin/users/${userId}`,
      init: { method: 'DELETE' },
      failMessage: 'Failed to delete user',
    });

  /** Replaces the user's invite link and shows the new one once, in the create dialog. */
  const handleNewInviteLink = async (user: AdminUser): Promise<void> => {
    if (!confirm(`Email ${user.email} a new invite link? Any earlier unused link stops working.`)) return;
    track(`${user.id}:invite`, true);
    try {
      const { invitePath, emailed } = await issuePasswordLink(user.id, 'invite');
      createDialog.show({ email: user.email, url: inviteUrl(invitePath), emailed });
    } catch (err) {
      toast.error(failureMessage(err));
    } finally {
      track(`${user.id}:invite`, false);
    }
  };

  const handleSuspend = (u: AdminUser): Promise<void> => {
    const suspend = !u.suspendedAt;
    return runUserAction({
      key: `${u.id}:suspend`,
      question: suspend
        ? `Suspend "${u.email}"? They are signed out everywhere and cannot sign in. Their sites are stopped too.`
        : `Reinstate "${u.email}"? They will be able to sign in again. Their sites stay stopped until an admin restarts them.`,
      url: `/api/admin/users/${u.id}/suspend`,
      init: { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ suspended: suspend }) },
    });
  };

  const handleSignOut = (u: AdminUser): Promise<void> =>
    runUserAction({
      key: `${u.id}:signout`,
      question: `Sign "${u.email}" out of every browser and the CLI?`,
      url: `/api/admin/users/${u.id}/sign-out`,
      init: { method: 'POST' },
    });

  const handleViewAs = async (user: AdminUser): Promise<void> => {
    if (!confirm(`View the dashboard as ${user.email}? It is read-only, ends after 30 minutes and is recorded.`)) return;
    track(`${user.id}:viewas`, true);
    try {
      const res = await fetch(`/api/admin/users/${user.id}/impersonate`, { method: 'POST' });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        toast.error(body?.error?.message ?? body?.error ?? 'Could not view as this user');
        track(`${user.id}:viewas`, false);
        return;
      }
      // A full load, so no admin state stays in memory under the user's session.
      window.location.href = '/dashboard';
    } catch {
      toast.error('Network error');
      track(`${user.id}:viewas`, false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold">Users</h2>
        <div className="flex gap-2">
          <Button variant="outline" asChild>
            <a href="/api/admin/users/export" download>Export CSV</a>
          </Button>
          <Button variant="outline" onClick={() => importDialog.show()}>Import Users</Button>
          <Button onClick={() => createDialog.show()}>Create User</Button>
        </div>
      </div>

      <UserBulkQuotaBar
        selected={users.filter((u) => selected.has(u.id)).map((u) => u.id)}
        emails={new Map(users.map((u) => [u.id, u.email]))}
        onChange={setSelected}
        onDone={refresh}
      />

      <Input
        type="search"
        aria-label="Search users"
        placeholder="Search by email or name"
        value={list.query}
        onChange={(e) => list.setQuery(e.target.value)}
        className="max-w-sm"
      />

      {/* Rows stay up while the next page loads, so Previous / Next do not jump. */}
      {loading && users.length === 0 ? (
        LOADING
      ) : (
        <div className="overflow-x-auto">
          {error && <p className="mb-4 text-sm text-destructive" role="alert">{error}</p>}
          <table aria-busy={loading} className={cn('w-full text-sm border-collapse', loading && 'opacity-60')}>
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="pb-2 pr-2 w-6">
                  <SelectAllCheckbox ids={users.map((u) => u.id)} selected={selected} onChange={setSelected} />
                </th>
                <th className="pb-2 pr-4">Email</th>
                <th className="pb-2 pr-4">Role</th>
                <th className="pb-2 pr-4">Projects</th>
                <th className="pb-2 pr-4">Domains</th>
                <th className="pb-2 pr-4">Created</th>
                <th className="pb-2">Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const isActing = [...acting].some((k) => k.startsWith(`${u.id}:`));
                const isChangingRole = acting.has(`${u.id}:role`);
                const isDeleting = acting.has(`${u.id}:delete`);
                const isContributor = u.role === 'CONTRIBUTOR';
                return (
                  <tr key={u.id} className="border-b">
                    <td className="py-3 pr-2">
                      <RowCheckbox id={u.id} label={u.email} selected={selected} onChange={setSelected} />
                    </td>
                    <td className="py-3 pr-4">
                      <div className="font-medium">{u.email}</div>
                      {u.name && <div className="text-xs text-muted-foreground">{u.name}</div>}
                    </td>
                    <td className="py-3 pr-4">
                      <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${
                        isContributor
                          ? 'bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200'
                          : 'bg-muted text-muted-foreground'
                      }`}>
                        {u.role}
                      </span>
                      {u.suspendedAt && (
                        <span
                          className="ml-1.5 inline-block px-2 py-0.5 rounded text-xs font-medium bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200"
                          title={`Suspended ${new Date(u.suspendedAt).toLocaleString()}`}
                        >
                          SUSPENDED
                        </span>
                      )}
                    </td>
                    <td className="py-3 pr-4">
                      <span className={`tabular-nums ${(u._count?.projects ?? 0) >= u.projectQuota ? 'text-amber-600 dark:text-amber-400 font-semibold' : ''}`}>
                        {u._count?.projects ?? 0} / {u.projectQuota}
                      </span>
                    </td>
                    <td className="py-3 pr-4">
                      <span className={`tabular-nums ${(u._count?.customDomains ?? 0) >= u.domainQuota ? 'text-amber-600 dark:text-amber-400 font-semibold' : ''}`}>
                        {u._count?.customDomains ?? 0} / {u.domainQuota}
                      </span>
                    </td>
                    <td className="py-3 pr-4 text-muted-foreground">
                      {new Date(u.createdAt).toLocaleDateString()}
                    </td>
                    <td className="py-3">
                      <div className="flex items-center gap-2">
                        {/* Promote / Demote */}
                        <button
                          title={isContributor ? 'Demote — Remove contributor privileges' : 'Promote — Grant contributor privileges'}
                          disabled={!!isActing}
                          onClick={() => handleChangeRole(u.id, u.role)}
                          className="inline-flex flex-col items-center gap-0.5 px-2 py-1.5 rounded-md border border-transparent text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                        >
                          {isChangingRole
                            ? <Loader2 className="w-4 h-4 animate-spin" />
                            : isContributor
                              ? <ShieldOff className="w-4 h-4" />
                              : <ShieldCheck className="w-4 h-4" />
                          }
                          <span className="text-[10px] leading-none font-medium">
                            {isContributor ? 'Demote' : 'Promote'}
                          </span>
                        </button>

                        {/* Reset Password */}
                        <button
                          title="Reset Password — Set a new password for this user"
                          disabled={!!isActing}
                          onClick={() => resetDialog.show(u)}
                          className="inline-flex flex-col items-center gap-0.5 px-2 py-1.5 rounded-md border border-transparent text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                        >
                          <KeyRound className="w-4 h-4" />
                          <span className="text-[10px] leading-none font-medium">Reset PW</span>
                        </button>

                        {/* New invite link: only while they have not chosen their own password */}
                        {u.mustResetPassword && (
                          <button
                            title="Email a new invite link — replaces any earlier unused link"
                            disabled={!!isActing}
                            onClick={() => void handleNewInviteLink(u)}
                            className="inline-flex flex-col items-center gap-0.5 px-2 py-1.5 rounded-md border border-transparent text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                          >
                            {acting.has(`${u.id}:invite`) ? <Loader2 className="w-4 h-4 animate-spin" /> : <MailPlus className="w-4 h-4" />}
                            <span className="text-[10px] leading-none font-medium">Invite link</span>
                          </button>
                        )}

                        {/* View as user */}
                        <button
                          title={isContributor ? 'Admins cannot be viewed as' : 'View as — see the dashboard as this user, read-only, for 30 minutes'}
                          disabled={!!isActing || isContributor}
                          onClick={() => void handleViewAs(u)}
                          className="inline-flex flex-col items-center gap-0.5 px-2 py-1.5 rounded-md border border-transparent text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                        >
                          {acting.has(`${u.id}:viewas`) ? <Loader2 className="w-4 h-4 animate-spin" /> : <Eye className="w-4 h-4" />}
                          <span className="text-[10px] leading-none font-medium">View as</span>
                        </button>

                        {/* Set Quota */}
                        <button
                          title="Set quotas — how many projects and custom domains this user can have"
                          disabled={!!isActing}
                          onClick={() => quotaDialog.show(u)}
                          className="inline-flex flex-col items-center gap-0.5 px-2 py-1.5 rounded-md border border-transparent text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                        >
                          <Gauge className="w-4 h-4" />
                          <span className="text-[10px] leading-none font-medium">Quota</span>
                        </button>

                        {/* Sign out everywhere */}
                        <button
                          title="Sign out — Revoke every browser session and CLI token"
                          disabled={!!isActing}
                          onClick={() => void handleSignOut(u)}
                          className="inline-flex flex-col items-center gap-0.5 px-2 py-1.5 rounded-md border border-transparent text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                        >
                          {acting.has(`${u.id}:signout`) ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogOut className="w-4 h-4" />}
                          <span className="text-[10px] leading-none font-medium">Sign out</span>
                        </button>

                        {/* Suspend / Unsuspend */}
                        <button
                          title={u.suspendedAt ? 'Unsuspend — Let this user sign in again' : 'Suspend — Block sign-in, sign out everywhere and stop their sites'}
                          disabled={!!isActing}
                          onClick={() => void handleSuspend(u)}
                          className="inline-flex flex-col items-center gap-0.5 px-2 py-1.5 rounded-md border border-transparent text-muted-foreground hover:bg-red-50 hover:text-red-600 hover:border-red-200 dark:hover:bg-red-950 dark:hover:text-red-400 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                        >
                          {acting.has(`${u.id}:suspend`)
                            ? <Loader2 className="w-4 h-4 animate-spin" />
                            : u.suspendedAt ? <UserCheck className="w-4 h-4" /> : <UserX className="w-4 h-4" />}
                          <span className="text-[10px] leading-none font-medium">{u.suspendedAt ? 'Unsuspend' : 'Suspend'}</span>
                        </button>

                        <div className="w-px h-8 bg-border" />

                        {/* Delete */}
                        <button
                          title="Delete — Permanently removes the user and all their projects"
                          disabled={!!isActing}
                          onClick={() => handleDelete(u.id, u.email)}
                          className="inline-flex flex-col items-center gap-0.5 px-2 py-1.5 rounded-md border border-transparent text-muted-foreground hover:bg-red-50 hover:text-red-600 hover:border-red-200 dark:hover:bg-red-950 dark:hover:text-red-400 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                        >
                          {isDeleting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                          <span className="text-[10px] leading-none font-medium">Delete</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {users.length === 0 && !error && (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-muted-foreground">
                    {list.query.trim() ? 'No users match your search.' : 'No users found.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {users.length > 0 && <Pagination {...list} onPageChange={list.setPage} />}

      {/* The dialogs are siblings, so each key needs its own prefix to stay unique. */}
      <ResetPasswordDialog
        key={`reset-${resetDialog.key}`}
        open={resetDialog.open}
        onOpenChange={resetDialog.setOpen}
        user={resetDialog.value}
        onReset={refresh}
      />
      <QuotaDialog
        key={`quota-${quotaDialog.key}`}
        open={quotaDialog.open}
        onOpenChange={quotaDialog.setOpen}
        user={quotaDialog.value}
        onSaved={refresh}
      />
      <ImportUsersDialog key={`import-${importDialog.key}`} open={importDialog.open} onOpenChange={importDialog.setOpen} onImported={refresh} />
      <CreateUserDialog
        key={`create-${createDialog.key}`}
        open={createDialog.open}
        onOpenChange={createDialog.setOpen}
        issued={createDialog.value}
        onCreated={refresh}
      />
    </div>
  );
}
