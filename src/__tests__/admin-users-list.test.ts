// GET /api/admin/users: the full list for the owner pickers, or one searched Page for the Users table.
const mockSession = { userId: 'admin', email: 'admin@entri.me', role: 'CONTRIBUTOR', mustResetPassword: false };
jest.mock('@/lib/get-session', () => ({ getSession: async () => mockSession }));
const mockListAllUsers = jest.fn(async () => [{ id: 'u1' }, { id: 'u2' }]);
const mockListUsersPage = jest.fn(async () => ({ rows: [{ id: 'u3' }], total: 31 }));
jest.mock('@/services/admin', () => ({ adminService: { listAllUsers: mockListAllUsers, listUsersPage: mockListUsersPage } }));
jest.mock('@/services/invite', () => ({ invitePath: jest.fn(), inviteService: {} }));
const mockPrisma = {
  user: { findMany: jest.fn(), count: jest.fn() },
  customDomain: { findMany: jest.fn() },
};
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/docker-ops', () => ({ dockerOps: {}, containerNameFor: jest.fn() }));
jest.mock('@/services/deployment', () => ({ deploymentService: {} }));
// The real one reads the env when it loads; nothing here signs or checks a session.
jest.mock('@/services/auth/auth.service', () => ({ SALT_ROUNDS: 4, authService: {} }));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/admin/users/route';
import { AdminService } from '@/services/admin/admin.service';

const get = async (path: string) => {
  const res = await GET(new NextRequest(`http://localhost${path}`));
  return { status: res.status, body: await res.json() };
};

beforeEach(() => {
  mockSession.role = 'CONTRIBUTOR';
  jest.clearAllMocks();
});

describe('GET /api/admin/users', () => {
  it('answers the full array when called bare, as the owner pickers do', async () => {
    const { status, body } = await get('/api/admin/users');
    expect(status).toBe(200);
    expect(body).toEqual({ success: true, data: [{ id: 'u1' }, { id: 'u2' }] });
    expect(mockListUsersPage).not.toHaveBeenCalled();
  });

  it('answers one Page when asked for a page, size or search', async () => {
    const { status, body } = await get('/api/admin/users?page=2&pageSize=25&q=%20Bob%20');
    expect(status).toBe(200);
    expect(body.data).toEqual({ items: [{ id: 'u3' }], total: 31, page: 2, pageSize: 25, pageCount: 2 });
    expect(mockListUsersPage).toHaveBeenCalledWith(expect.objectContaining({ skip: 25, take: 25, q: 'Bob' }));
    expect(mockListAllUsers).not.toHaveBeenCalled();
  });

  it('answers 400 for a bad page, without querying', async () => {
    const { status, body } = await get('/api/admin/users?page=0');
    expect(status).toBe(400);
    expect(body.success).toBe(false);
    expect(mockListUsersPage).not.toHaveBeenCalled();
  });

  it('refuses anyone but an admin, paged or not', async () => {
    mockSession.role = 'USER';
    expect((await get('/api/admin/users')).status).toBe(403);
    expect((await get('/api/admin/users?page=1&q=a')).status).toBe(403);
    expect(mockListAllUsers).not.toHaveBeenCalled();
    expect(mockListUsersPage).not.toHaveBeenCalled();
  });
});

describe('AdminService.listUsersPage', () => {
  const service = new AdminService({} as never, {} as never, {} as never, {} as never, {} as never);
  const user = (id: string) => ({ id, email: `${id}@entri.me`, _count: { projects: 1 } });

  beforeEach(() => {
    mockPrisma.user.findMany.mockResolvedValue([user('u1'), user('u2')]);
    mockPrisma.user.count.mockResolvedValue(42);
    mockPrisma.customDomain.findMany.mockResolvedValue([{ project: { userId: 'u1' } }, { project: { userId: 'u1' } }]);
  });

  it('reads one stable page, searching email or name case-insensitively, never the password hash', async () => {
    const result = await service.listUsersPage({ skip: 25, take: 25, q: 'Bob' });

    const where = {
      OR: [{ email: { contains: 'Bob', mode: 'insensitive' } }, { name: { contains: 'Bob', mode: 'insensitive' } }],
    };
    const [args] = mockPrisma.user.findMany.mock.calls[0];
    expect(args).toMatchObject({ where, skip: 25, take: 25, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    expect(args.select.passwordHash).toBeUndefined();
    expect(args.select.name).toBe(true);
    expect(mockPrisma.user.count).toHaveBeenCalledWith({ where });
    expect(result.total).toBe(42);
  });

  it('counts custom domains for the users on this page only', async () => {
    const { rows } = await service.listUsersPage({ skip: 0, take: 25, q: '' });

    expect(mockPrisma.user.findMany.mock.calls[0][0].where).toEqual({});
    expect(mockPrisma.customDomain.findMany).toHaveBeenCalledWith({
      where: { project: { userId: { in: ['u1', 'u2'] } } },
      select: { project: { select: { userId: true } } },
    });
    expect(rows.map((r) => r._count)).toEqual([
      { projects: 1, customDomains: 2 },
      { projects: 1, customDomains: 0 },
    ]);
  });
});
