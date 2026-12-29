import { readdirSync } from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';
import * as jose from 'jose';
import { proxy } from '@/proxy';

const SECRET = 'test-secret';

beforeAll(() => {
  process.env.BASE_DOMAIN = 'example.test';
  process.env.JWT_SECRET = SECRET;
  delete process.env.CUSTOM_DOMAINS_ENABLED;
});

async function get(path: string, cookie?: string) {
  const headers: Record<string, string> = { host: 'localhost:3000' };
  if (cookie) headers.cookie = cookie;
  return proxy(new NextRequest(`http://localhost:3000${path}`, { headers }));
}

describe('login guard on platform pages', () => {
  // Every top-level page of the (dashboard) route group renders the dashboard shell.
  it.each(['/dashboard', '/dashboard/admin', '/settings', '/projects/abc'])(
    'sends a signed-out visitor from %s to the login page',
    async (path) => {
      const res = await get(path);
      expect(res.status).toBe(307);
      const location = new URL(res.headers.get('location') ?? '');
      expect(location.pathname).toBe('/login');
      expect(location.searchParams.get('from')).toBe(path);
    },
  );

  it('covers every top-level page of the (dashboard) route group', async () => {
    // A page added there but missing from the login list fails here, not in production.
    const pages = readdirSync(path.join(process.cwd(), 'src/app/(dashboard)'), { withFileTypes: true })
      // Route groups "(x)" and private "_x" folders are not URL segments.
      .filter((entry) => entry.isDirectory() && !/^[(_]/.test(entry.name))
      .map((entry) => `/${entry.name}`);
    expect(pages.length).toBeGreaterThan(0);
    for (const page of pages) expect((await get(page)).status).toBe(307);
  });

  it('leaves public pages, and paths that only look similar, open', async () => {
    for (const path of ['/', '/explore', '/docs', '/login', '/projectsx', '/settingsy']) {
      expect((await get(path)).status).toBe(200);
    }
  });

  it('lets a signed-in user through', async () => {
    const token = await new jose.SignJWT({ userId: 'u1', role: 'USER' })
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode(SECRET));
    for (const path of ['/dashboard', '/settings', '/projects/abc']) {
      expect((await get(path, `auth-token=${token}`)).status).toBe(200);
    }
  });
});

describe('a nameless cookie holding a valid session', () => {
  it('signs no one in, in production', async () => {
    const env = process.env as Record<string, string | undefined>;
    const saved = env.NODE_ENV;
    env.NODE_ENV = 'production';
    try {
      const token = await new jose.SignJWT({ sub: 'u1', role: 'USER' })
        .setProtectedHeader({ alg: 'HS256' })
        .setExpirationTime('5m')
        .sign(new TextEncoder().encode(SECRET));
      expect((await get('/dashboard', `=__Host-auth-token=${token}`)).status).toBe(307);
      // Control: the same token under the real name is a session.
      expect((await get('/dashboard', `__Host-auth-token=${token}`)).status).toBe(200);
    } finally {
      env.NODE_ENV = saved;
    }
  });
});

describe('admin pages while viewing as a user', () => {
  it('sends a view-as session away from admin pages, whatever role it claims', async () => {
    const token = await new jose.SignJWT({ sub: 'u1', role: 'CONTRIBUTOR', imp: 'admin' })
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode(SECRET));
    const res = await get('/dashboard/admin/users', `auth-token=${token}`);
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get('location') ?? '').pathname).toBe('/dashboard');
  });
});

describe('cross-origin guard', () => {
  async function post(path: string, origin: string) {
    return proxy(new NextRequest(`http://localhost:3000${path}`, { method: 'POST', headers: { host: 'localhost:3000', origin } }));
  }

  // Next decodes the path before routing, so an encoded spelling still reaches the API route.
  it.each(['/api/tokens', '/%61pi/tokens', '/%61pi/projects/upload'])('refuses a POST to %s from a tenant site', async (path) => {
    expect((await post(path, 'http://evil.example.test')).status).toBe(403);
  });

  it('lets a same-origin POST through', async () => {
    expect((await post('/api/tokens', 'http://localhost:3000')).status).toBe(200);
  });

  it.each(['/_next/static/x.js', '/_next/image?url=x', '/favicon.ico'])('refuses a foreign POST to static path %s', async (path) => {
    expect((await post(path, 'http://evil.example.test')).status).toBe(403);
  });

  it.each(['/_next/static/chunks/app.js', '/_next/image?url=%2Fa.png&w=64&q=75', '/favicon.ico'])('still serves GET %s', async (path) => {
    const res = await get(path);
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
  });

  // A session that must reset its password is redirected everywhere else, so these pass only through the static shortcut.
  it.each(['/_next/static/chunks/app.js', '/_next/image?url=%2Fa.png&w=64&q=75', '/favicon.ico'])('serves GET %s to a session that must reset its password', async (path) => {
    const token = await new jose.SignJWT({ userId: 'u1', role: 'USER', mustResetPassword: true })
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode(SECRET));
    const res = await get(path, `auth-token=${token}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
  });
});

describe('trailing-slash redirect', () => {
  it.each([
    ['/dashboard/', '/dashboard'],
    ['/dashboard///', '/dashboard'],
    ['/a//b//', '/a//b'],
  ])('redirects %s to %s', async (from, to) => {
    const res = await get(from);
    expect(res.status).toBe(308);
    expect(new URL(res.headers.get('location') ?? '').pathname).toBe(to);
  });

  it('trims a long run of slashes in linear time', async () => {
    const path = `/${'/'.repeat(50_000)}x/`;
    const started = performance.now();
    const res = await get(path);
    expect(performance.now() - started).toBeLessThan(500); // the quadratic trim took over a second here
    expect(new URL(res.headers.get('location') ?? '').pathname).toBe(path.slice(0, -1));
  });
});
