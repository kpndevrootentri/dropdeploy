import { NextRequest, NextResponse } from 'next/server';
import { GET } from '@/app/api/proxy/[slug]/[[...path]]/route';
import { clearProxyCache } from '@/lib/proxy-cache';

const findFirst = jest.fn();
const mockServeStaticFile = jest.fn(async () => new NextResponse('file'));
const upstream = jest.fn(async () => new Response('app'));

jest.mock('@/lib/prisma', () => ({
  prisma: {
    deployment: { findFirst: (...args: unknown[]) => findFirst(...args) },
    proxyHit: { create: () => Promise.resolve() },
  },
}));

jest.mock('@/lib/config', () => ({
  getConfig: () => ({ BASE_DOMAIN: 'app.test', NODE_ENV: 'production', STATIC_SERVE_DIR: '/srv/static-sites' }),
}));

jest.mock('@/lib/static-serve', () => ({ serveStaticFile: () => mockServeStaticFile() }));
jest.mock('@/services/project-access', () => ({ projectAccessService: {} }));
jest.mock('@/services/auth', () => ({ authService: {} }));

/** Requests `url` on `host` with the catch-all params Next would hand the route. */
const open = (url: string, path: string[], host = 'shop.app.test') =>
  GET(new NextRequest(url, { headers: { host } }), { params: Promise.resolve({ slug: 'shop', path }) });

describe.each(['STATIC_FILES', 'CONTAINER'])('executable downloads on a %s site', (servingMethod) => {
  const realFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    clearProxyCache();
    findFirst.mockResolvedValue({
      containerPort: 4123,
      servingMethod,
      projectId: 'p1',
      project: { id: 'p1', isPrivate: false, userId: 'u1', cohortId: null, stoppedAt: null, user: { suspendedAt: null } },
    });
    global.fetch = upstream as unknown as typeof fetch;
  });

  afterAll(() => {
    global.fetch = realFetch;
  });

  it.each([
    ['https://shop.app.test/setup.exe', ['setup.exe']],
    ['https://shop.app.test/Setup.EXE', ['Setup.EXE']],
    ['https://shop.app.test/downloads/App.apk?v=2', ['downloads', 'App.apk']],
    ['https://shop.app.test/a%2Eexe', ['a.exe']],
    // Still encoded after Next's decode (from /a%252Eexe): the app would decode it to a.exe.
    ['https://shop.app.test/a%252Eexe', ['a%2Eexe']],
    ['https://shop.app.test/setup.exe/', ['setup.exe']],
    // Windows saves "setup.exe." as setup.exe.
    ['https://shop.app.test/setup.exe.', ['setup.exe.']],
    ['https://shop.app.test/setup.exe.%20.%20', ['setup.exe. . ']],
    ['https://shop.app.test/installer.dmg//', ['installer.dmg', '']],
  ])('refuses %s with a plain 404, before it reaches the site', async (url, path) => {
    const res = await open(url, path);

    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await res.text()).toBe('Not found');
    expect(findFirst).not.toHaveBeenCalled();
    expect(mockServeStaticFile).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
  });

  it('refuses them on a custom domain too', async () => {
    const res = await open('https://shop.example.com/Setup.msi', ['Setup.msi'], 'shop.example.com');
    expect(res.status).toBe(404);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it.each([
    [[]],
    [['index.html']],
    [['assets', 'style.css']],
    [['assets', 'app.js']],
    [['logo.png']],
    [['site.zip']],
    [['exe']],
    [['setupexe']],
    [['exe', 'notes.txt']],
    [['100%']],
    // An API path ending in an email or domain, common in student apps.
    [['api', 'users', 'a@gmail.com']],
  ])('serves %j', async (path) => {
    const res = await open(`https://shop.app.test/${path.join('/')}`, path);

    expect(res.status).toBe(200);
    expect(servingMethod === 'STATIC_FILES' ? mockServeStaticFile : upstream).toHaveBeenCalledTimes(1);
  });

  it('checks a name ending in a long run of dots quickly', async () => {
    const name = `a${'.'.repeat(16000)}x`;
    await open('https://shop.app.test/warm', ['warm']);
    const start = performance.now();
    const res = await open(`https://shop.app.test/${name}`, [name]);
    expect(performance.now() - start).toBeLessThan(50);
    expect(res.status).toBe(200);
  });
});

describe('container responses', () => {
  const realFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    clearProxyCache();
    findFirst.mockResolvedValue({
      containerPort: 4123,
      servingMethod: 'CONTAINER',
      projectId: 'p1',
      project: { id: 'p1', isPrivate: false, userId: 'u1', cohortId: null, stoppedAt: null, user: { suspendedAt: null } },
    });
    global.fetch = upstream as unknown as typeof fetch;
  });

  afterAll(() => {
    global.fetch = realFetch;
  });

  const reply = (headers: Record<string, string>) => upstream.mockResolvedValueOnce(new Response('MZ', { headers }));

  it.each([
    [{ 'content-disposition': 'attachment; filename="setup.exe"' }],
    [{ 'content-disposition': 'attachment; filename=Setup.EXE' }],
    [{ 'content-disposition': "attachment; filename*=UTF-8''setup%2Eexe" }],
    [{ 'content-disposition': 'attachment; filename="setup.exe. "' }],
    [{ 'content-type': 'application/x-msdownload' }],
    [{ 'content-type': 'application/vnd.android.package-archive; charset=binary' }],
  ])('refuses a download the app names or types as a program: %j', async (headers) => {
    reply(headers);
    const res = await open('https://shop.app.test/download', ['download']);

    expect(res.status).toBe(404);
    expect(await res.text()).toBe('Not found');
  });

  it('checks a download name ending in a long run of dots quickly', async () => {
    reply({ 'content-disposition': 'attachment; filename="warm.txt"' });
    await open('https://shop.app.test/download', ['download']);
    reply({ 'content-disposition': `attachment; filename="a${'.'.repeat(16000)}x"` });
    const start = performance.now();
    const res = await open('https://shop.app.test/download', ['download']);
    expect(performance.now() - start).toBeLessThan(50);
    expect(res.status).toBe(200);
  });

  it.each([
    [{}, ['files', 'payload.bin'], "inline; filename*=UTF-8''payload.bin"],
    [{}, [], "inline; filename*=UTF-8''index"],
    [{ 'content-disposition': 'attachment' }, ['export'], "attachment; filename*=UTF-8''export"],
    [{ 'content-disposition': 'attachment; filename=""' }, ['export'], "attachment; filename*=UTF-8''export"],
    [{ 'content-disposition': 'attachment; filename="report 1.csv"' }, ['export'], "attachment; filename*=UTF-8''report%201.csv"],
  ])('always names the download, so a link\'s download attribute cannot: %j %j', async (headers, path, expected) => {
    reply(headers);
    const res = await open(`https://shop.app.test/${path.join('/')}`, path);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe(expected);
  });
});
