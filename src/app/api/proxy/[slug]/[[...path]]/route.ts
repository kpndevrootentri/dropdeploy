import { NextRequest, NextResponse } from 'next/server';
import { splitCookiesString } from 'next/dist/server/web/utils';
import { prisma } from '@/lib/prisma';
import * as nodePath from 'path';
import { serveStaticFile, STATIC_FILE_HEADER, STATIC_SIZE_HEADER } from '@/lib/static-serve';
import { isOverDailyLimit, mayHandOff, meterResponse, secondsUntilUtcMidnight } from '@/lib/site-bandwidth';
import { recordProxyHit } from '@/lib/proxy-hits';
import { browserOf, channelOf, deviceOf, osOf, redactPath, utmOf } from '@/lib/visitor-info';
import { analyticsScriptResponse } from '@/lib/analytics-script';
import { collectSiteEvent } from '@/lib/site-events';
import { getClientIp } from '@/lib/rate-limit';
import { getSiteToken, isAuthSetCookie, withoutAuthCookie } from '@/lib/auth-cookie';
import { getConfig } from '@/lib/config';
import { isLocalDev } from '@/lib/project-url';
import { isPlatformHost, mayServeTenant } from '@/lib/platform-host';
import { publicLocation } from '@/lib/upstream-location';
import { secretMatches } from '@/lib/secret-matches';
import { projectAccessService } from '@/services/project-access';
import { authService } from '@/services/auth';
import { cachedSiteAccess, cachedSiteRoute, SITE_ROUTE_SELECT } from '@/lib/proxy-cache';

export const dynamic = 'force-dynamic';

/** Only the referrer's host is kept: the full URL can carry another site's path and query string. */
function refererHost(referer: string | null): string | null {
  if (!referer) return null;
  try {
    return new URL(referer).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/**
 * Counts a page load: a GET the browser navigates to, or any GET from a client that sends no
 * Sec-Fetch-Mode (bots, curl). fetch/XHR calls, preflights and Next.js RSC requests are not views.
 */
function recordPageView(
  request: NextRequest,
  { project, path, status, startedAt }: { project: { id: string; analytics?: string }; path: string; status: number; startedAt: number },
): void {
  if (project.analytics === 'off') return;
  if (request.method !== 'GET' || request.headers.has('rsc')) return;
  if ((request.headers.get('sec-fetch-mode') ?? 'navigate') !== 'navigate') return;
  // Browser prefetches still count: an opened prefetch is served from cache, so the server never sees a second request.
  const ua = request.headers.get('user-agent') ?? '';
  const device = deviceOf(ua);
  const referer = refererHost(request.headers.get('referer'));
  const utm = utmOf(request.nextUrl.searchParams);
  recordProxyHit({
    projectId: project.id,
    path: redactPath(path),
    referer,
    device,
    status,
    durationMs: Math.round(performance.now() - startedAt),
    browser: browserOf(ua),
    os: osOf(ua, request.headers.get('sec-ch-ua-platform')),
    channel: channelOf(referer, request.headers.get('host')?.split(':')[0].toLowerCase() ?? null, utm),
    ...utm,
    ...(device !== 'bot' && { visitor: { ip: getClientIp(request), ua } }),
  });
}

/**
 * Hop-by-hop headers that must not be forwarded between proxies per RFC 7230.
 */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
]);

/**
 * Headers to strip from the upstream response.
 * Node.js fetch automatically decompresses gzip/br/deflate responses, so
 * forwarding content-encoding would tell the browser to decompress an already
 * decompressed body — causing a "Content Encoding Error". content-length is
 * also stale after decompression and must be dropped.
 */
const STRIP_RESPONSE = new Set([
  'content-encoding',
  'content-length',
  // `cookies` would wipe every cookie on BASE_DOMAIN, the dashboard session and other tenants' included.
  'clear-site-data',
  // The edge would send whichever static file it names, another site's private files included.
  STATIC_FILE_HEADER,
  // A tenant app could otherwise under-report its own bandwidth.
  STATIC_SIZE_HEADER,
]);

/**
 * Caddy sets this to INTERNAL_EDGE_TOKEN on every request it proxies (infra/caddy/Caddyfile),
 * overwriting any client value: it may then send static files itself. Never forwarded to a container.
 */
const STATIC_EDGE_HEADER = 'x-entrify-static-edge';

/**
 * A private site's responses are never reused without asking us: every load
 * revalidates, and a 304 is only sent after the gate has passed. ETags still
 * save re-downloading unchanged files. Shared caches must not store them.
 */
const PRIVATE_CACHE_CONTROL = 'private, no-cache';

/** Longest wait for a deployed app to send response headers. */
const UPSTREAM_HEADERS_TIMEOUT_MS = 60_000;

/** One malware or fake-installer site could get Safe Browsing to flag the shared domain, every tenant and the dashboard with it. */
const BLOCKED_DOWNLOAD_EXTENSIONS = [
  '.exe', '.msi', '.msix', '.msp', '.scr', '.pif', '.cpl', '.bat', '.cmd', '.ps1', '.vbs', '.vbe', '.jse',
  '.wsf', '.hta', '.apk', '.aab', '.xapk', '.ipa', '.dmg', '.pkg', '.mpkg', '.deb', '.rpm', '.appimage', '.snap',
  '.jar', '.run', '.iso',
];

/** Content types that save as a runnable program whatever the URL or filename. */
const BLOCKED_DOWNLOAD_TYPES = new Set([
  'application/x-msdownload', 'application/x-msdos-program', 'application/x-dosexec', 'application/x-msi',
  'application/x-ms-installer', 'application/vnd.microsoft.portable-executable',
  'application/vnd.android.package-archive', 'application/x-apple-diskimage', 'application/java-archive',
  'application/x-debian-package', 'application/x-rpm', 'application/x-redhat-package-manager',
  'application/x-iso9660-image',
]);

function hasBlockedExtension(name: string): boolean {
  // Windows drops trailing dots and spaces when saving, so "setup.exe." saves as setup.exe.
  // The lookbehind starts the match only at a run's first character, keeping long runs linear-time.
  const saved = name.toLowerCase().replace(/(?<![.\s])[.\s]+$/, '');
  return BLOCKED_DOWNLOAD_EXTENSIONS.some((ext) => saved.endsWith(ext));
}

function isBlockedDownload(path: string[]): boolean {
  let decoded = path.join('/');
  // As the app will read it: it decodes the path we forward once more.
  try { decoded = decodeURIComponent(decoded); } catch { /* a stray %: leave it as it is */ }
  return hasBlockedExtension(decoded.split('/').filter(Boolean).pop() ?? '');
}

/** Answered like a missing static file, for static and container sites alike. */
const blockedDownload = () =>
  new NextResponse('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

/**
 * The name a container response is saved under: the app's own filename when it
 * gives one, else the URL's last segment. The proxy always sends this name, so a
 * page's download="…" attribute cannot pick another one.
 */
function downloadName(disposition: string, path: string[]): string {
  const decode = (text: string) => { try { return decodeURIComponent(text); } catch { return text; } };
  // A blank name would let the browser fall back to the download attribute.
  const fromHeader = decode(/filename\*?\s*=\s*(?:[\w-]+'[^']*')?"?([^";]*)/i.exec(disposition)?.[1] ?? '').trim();
  return fromHeader || decode(path.filter(Boolean).pop() ?? '').trim() || 'index';
}

/**
 * Returns a 3D isometric HTML page showing `status`, for visitors a site cannot be shown to.
 * `heading`, `message` and `link.label` are written as HTML: pass fixed text only.
 */
function errorPage(status: number, heading: string, message: string, link?: { href: string; label: string }): NextResponse {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${status} ${heading}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

  body {
    min-height: 100vh;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    background: #060608;
    font-family: -apple-system, BlinkMacSystemFont, sans-serif;
    overflow: hidden;
    gap: 40px;
  }

  /* Ambient orbs */
  .orb {
    position: fixed;
    border-radius: 50%;
    filter: blur(100px);
    pointer-events: none;
    z-index: 0;
  }
  .orb-1 {
    width: 560px; height: 560px;
    background: radial-gradient(circle, rgba(124,58,237,0.28), transparent 70%);
    top: -180px; left: -120px;
    animation: d1 16s ease-in-out infinite alternate;
  }
  .orb-2 {
    width: 480px; height: 480px;
    background: radial-gradient(circle, rgba(219,39,119,0.2), transparent 70%);
    bottom: -140px; right: -100px;
    animation: d2 20s ease-in-out infinite alternate;
  }
  .orb-3 {
    width: 360px; height: 360px;
    background: radial-gradient(circle, rgba(14,165,233,0.14), transparent 70%);
    top: 50%; left: 50%;
    transform: translate(-50%,-50%);
    animation: d3 13s ease-in-out infinite alternate;
  }
  @keyframes d1 { to { transform: translate(50px, 35px); } }
  @keyframes d2 { to { transform: translate(-35px, -50px); } }
  @keyframes d3 { to { transform: translate(-50%,-52%) scale(1.15); } }

  /* Digits row */
  .digits {
    position: relative;
    z-index: 1;
    display: flex;
    align-items: flex-end;
    justify-content: center;
    gap: 8px;
  }

  /* Each digit: isometric 3D block letter via perspective tilt + layered text-shadow extrusion */
  .d {
    display: inline-block;
    font-size: 148px;
    font-weight: 900;
    line-height: 1;
    letter-spacing: -2px;
    color: #ddd6fe;
    /* Isometric camera angle */
    transform: perspective(380px) rotateX(22deg) rotateY(-14deg) translateY(0);
    /* Extrusion depth: 12 shadow layers stepping down-right */
    text-shadow:
      2px  3px 0 #a78bfa,
      4px  6px 0 #9333ea,
      6px  9px 0 #7c3aed,
      8px  12px 0 #6d28d9,
      10px 15px 0 #5b21b6,
      12px 18px 0 #4c1d95,
      14px 21px 0 #3b0764,
      16px 23px 0 rgba(20,5,50,0.7),
      18px 25px 0 rgba(10,2,28,0.4);
    filter: drop-shadow(0 28px 48px rgba(109,40,217,0.45));
    animation: bob 5s ease-in-out infinite;
  }

  /* Stagger each digit's bob */
  .d:nth-child(1) { animation-delay:  0s; }
  .d:nth-child(2) { animation-delay: -1.8s; }
  .d:nth-child(3) { animation-delay: -3.4s; }

  @keyframes bob {
    0%,100% { transform: perspective(380px) rotateX(22deg) rotateY(-14deg) translateY(0px); }
    50%      { transform: perspective(380px) rotateX(22deg) rotateY(-14deg) translateY(-14px); }
  }

  /* Text below */
  .label {
    position: relative;
    z-index: 1;
    text-align: center;
  }
  .label h2 {
    font-size: 21px;
    font-weight: 600;
    color: #e2e8f0;
    letter-spacing: -0.2px;
    margin-bottom: 10px;
  }
  .divider {
    width: 44px; height: 2px;
    margin: 0 auto 12px;
    border-radius: 2px;
    background: linear-gradient(90deg, #7c3aed, #db2777);
  }
  .label p {
    font-size: 14px;
    color: #94a3b8;
    line-height: 1.6;
  }
  .btn {
    display: inline-block;
    margin-top: 24px;
    padding: 9px 20px;
    border-radius: 8px;
    font-size: 13px;
    font-weight: 500;
    color: #0a0a0a;
    background: #c4b5fd;
    text-decoration: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .orb, .d { animation: none; }
  }
</style>
</head>
<body>
  <div class="orb orb-1"></div>
  <div class="orb orb-2"></div>
  <div class="orb orb-3"></div>

  <div class="digits">
    ${[...String(status)].map((digit) => `<span class="d">${digit}</span>`).join('\n    ')}
  </div>

  <div class="label">
    <h2>${heading}</h2>
    <div class="divider"></div>
    <p>${message}</p>
    ${link ? `<a class="btn" target="_blank" rel="noopener" href="${link.href.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}">${link.label}</a>` : ''}
  </div>
</body>
</html>`;

  return new NextResponse(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

/** The styled page for a browser; fetch and XHR callers of the site keep getting `{ error }` JSON. */
function visitorError(request: NextRequest, status: number, error: string, heading: string, message: string): NextResponse {
  const response = request.headers.get('accept')?.includes('text/html')
    ? errorPage(status, heading, message)
    : NextResponse.json({ error }, { status });
  response.headers.set('Vary', 'Accept');
  return response;
}

/**
 * In-app reverse proxy for deployed containers.
 *
 * Reached via the middleware rewrite:
 *   {slug}.domain.in/some/path  →  /api/proxy/{slug}/some/path
 *
 * Flow:
 *  1. Look up the active (DEPLOYED) deployment for the slug.
 *  2. If the project is private, verify the site-view cookie names someone who may view it.
 *  3. Forward the HTTP request to http://127.0.0.1:{containerPort}/{path}.
 *  4. Stream the upstream response back to the client.
 *
 * No nginx config file is written or reloaded on deployment — routing is
 * resolved dynamically from the database, memoised for a moment (src/lib/proxy-cache.ts).
 */
async function handler(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string; path?: string[] }> }
): Promise<NextResponse> {
  const { slug, path = [] } = await params;

  // Tenant content must never be served on a platform origin — on the
  // dashboard host it would run with the viewer's dashboard session. Checked
  // here, where the content is served, so no path that skips or out-parses
  // the rewrite in src/proxy.ts can reach it.
  const { BASE_DOMAIN, NODE_ENV } = getConfig();
  if (!mayServeTenant(request.headers.get('host') ?? '', slug, BASE_DOMAIN, NODE_ENV === 'production')) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  // /_entrify/ is reserved on every site for the analytics page script and its collector.
  const reserved = path[0] === '_entrify' ? path.slice(1).join('/') : null;
  if (reserved === 'a.js' && ['GET', 'HEAD'].includes(request.method)) {
    return analyticsScriptResponse(request.nextUrl.searchParams.get('v'));
  }
  if (reserved !== null && reserved !== 'e') return NextResponse.json({ error: 'Not found' }, { status: 404 });

  if (isBlockedDownload(path)) return blockedDownload();

  // Resolve active deployment port from DB, including project privacy flag
  const deployment = await cachedSiteRoute(slug, () => prisma.deployment.findFirst({
    where: { subdomain: slug, status: 'DEPLOYED' },
    select: SITE_ROUTE_SELECT,
  }));

  if (!deployment) {
    return visitorError(request, 404, `No active deployment found for "${slug}"`,
      'Site not found', 'There is no site at this address. Check the link, or ask the person who shared it.');
  }

  // An admin stop or the owner's suspension takes the site down. Checked here
  // because a static site has no container to stop.
  if (deployment.project.stoppedAt || deployment.project.user.suspendedAt) {
    return visitorError(request, 503, 'This site is unavailable.', 'Site paused', "This site isn't available right now.");
  }

  // ── Private URL gate ─────────────────────────────────────────────────────
  // Authorize the project owner, anyone on the per-project access list (specific
  // user or allowed email domain), platform admins (CONTRIBUTOR) and active mentors
  // of the project's batch. A logged-in user who is none of these is denied —
  // being authenticated is not enough.
  //
  // Only the site-view cookie counts here; the dashboard session is host-only and
  // never reaches tenant hosts. A tenant can plant a site-view cookie, but that
  // only shows a visitor private sites as another user, never the dashboard.
  // ponytail: the site-view cookie is scoped to .BASE_DOMAIN, so private sites on
  // custom domains always deny; supporting them needs a per-site redirect
  // handshake through the dashboard that sets a host-only cookie on each tenant host.
  if (deployment.project.isPrivate) {
    const token = getSiteToken(request);
    let authorized = false;
    let signedIn = false;
    let unverified: boolean | undefined;

    if (token) {
      try {
        ({ signedIn, authorized, unverified } = await cachedSiteAccess(token, deployment.project, async () => {
          // verifySiteSession, not a bare JWT check: a revoked session or a removed
          // collaborator must lose access now, not when the token expires.
          const user = await authService.verifySiteSession(token);
          // Someone still on an invited or admin-reset password signs in with a password
          // they didn't choose; like every API route, the site waits until they set their own.
          // They see the sign-in page: signing in sends them on to set their password.
          const hasOwnPassword = !user.mustResetPassword;
          const viewer = { userId: user.userId, email: user.email, role: user.role };
          const allowed = hasOwnPassword && await projectAccessService.canView(
            { id: deployment.project.id, userId: deployment.project.userId, cohortId: deployment.project.cohortId },
            viewer,
          );
          return {
            signedIn: hasOwnPassword,
            authorized: allowed,
            // Asked only of someone denied, and shown only to people on the list, so it reveals the list to no one else.
            unverified: hasOwnPassword && !allowed && await projectAccessService.needsVerifiedEmail(deployment.project.id, viewer),
          };
        }));
      } catch {
        // Expired, tampered or revoked token — treat as unauthenticated. Not cached.
      }
    }

    if (!authorized) {
      if (signedIn && unverified) {
        const dashboard = getConfig().NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '');
        return errorPage(401, 'Verify your email',
          'You are on this site\'s access list, but your email is not verified yet. Use "Forgot password" to get a link by email, set your password from it, then reload this page.',
          dashboard ? { href: `${dashboard}/forgot-password`, label: 'Forgot password' } : undefined);
      }
      if (signedIn) {
        return errorPage(401, 'Access Denied', "You don't have access to this site. Ask its owner to add you.");
      }
      // Signing in sets the site-view cookie on BASE_DOMAIN only, so it cannot help on a custom domain.
      if (!isPlatformHost(request.headers.get('host') ?? '', BASE_DOMAIN)) {
        return errorPage(401, 'Access Denied', "You don't have permission to view this page.");
      }
      // Absolute, or the link would resolve on the tenant host.
      const dashboard = getConfig().NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '');
      return errorPage(401, 'Access Denied', 'This site is private. Sign in to Entrify, then reload this page.',
        dashboard ? { href: `${dashboard}/login`, label: 'Sign in' } : undefined);
    }
  }
  // ─────────────────────────────────────────────────────────────────────────

  // After the private gate, so only people who may see a private site can add to its numbers.
  if (reserved === 'e') {
    return request.method === 'POST' ? collectSiteEvent(request, deployment.project)
      : NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  if (isOverDailyLimit(deployment.projectId)) {
    const page = errorPage(429, 'Bandwidth limit reached', 'This site has reached its daily bandwidth limit. It will be back tomorrow (UTC).');
    page.headers.set('Retry-After', String(secondsUntilUtcMidnight()));
    page.headers.set('Cache-Control', 'no-store');
    return page;
  }

  // Catch-all params drop a trailing slash; Django/WordPress routes depend on it.
  const trailingSlash = request.nextUrl.pathname.endsWith('/') ? '/' : '';
  const targetPath = path.length > 0 ? `/${path.join('/')}${trailingSlash}` : '/';

  if (deployment.servingMethod === 'STATIC_FILES') {
    const { STATIC_SERVE_DIR, INTERNAL_EDGE_TOKEN } = getConfig();
    const serveDir = nodePath.join(STATIC_SERVE_DIR, slug);
    // Off without a configured token: then no client and no other proxy can switch it on.
    const handOff = !!INTERNAL_EDGE_TOKEN && ['GET', 'HEAD'].includes(request.method)
      && secretMatches(request.headers.get(STATIC_EDGE_HEADER), INTERNAL_EDGE_TOKEN) && mayHandOff(request);
    const startedAt = performance.now();
    const response = await serveStaticFile(serveDir, targetPath, {
      // Path rewriting is only needed in localhost dev where the site is served under
      // /api/proxy/{slug}/. In production the site owns its own subdomain so absolute
      // paths (/_next/static/...) resolve correctly without any rewriting.
      slug: isLocalDev() ? slug : undefined,
      ifNoneMatch: request.headers.get('if-none-match'),
      edgeRoot: handOff ? STATIC_SERVE_DIR : undefined,
    });
    if (!response) {
      return visitorError(request, 404, 'Static files not found. Try redeploying.',
        'Page not found', 'This site has nothing to show yet. Try again later.');
    }
    if (deployment.project.isPrivate) response.headers.set('Cache-Control', PRIVATE_CACHE_CONTROL);
    recordPageView(request, { project: deployment.project, path: targetPath, status: response.status, startedAt });
    return meterResponse(deployment.projectId, request, response);
  }

  if (!deployment.containerPort) {
    return visitorError(request, 404, `No active deployment found for "${slug}"`,
      'Site not found', 'There is no site at this address. Check the link, or ask the person who shared it.');
  }

  const targetUrl = `http://127.0.0.1:${deployment.containerPort}${targetPath}${request.nextUrl.search}`;

  // Build forwarded headers — strip hop-by-hop, host, accept-encoding and the edge token.
  // Cookies are forwarded so apps can keep their own sessions, minus the
  // platform's session and site-view cookies: they are the visitor's Entrify
  // tokens and must never reach tenant code.
  const forwardHeaders = new Headers();
  for (const [key, value] of request.headers.entries()) {
    const k = key.toLowerCase();
    if (!HOP_BY_HOP.has(k) && k !== 'host' && k !== 'accept-encoding' && k !== 'cookie' && k !== STATIC_EDGE_HEADER) {
      forwardHeaders.set(key, value);
    }
  }
  const appCookies = withoutAuthCookie(request.headers.get('cookie'));
  if (appCookies) forwardHeaders.set('cookie', appCookies);
  const publicHost = request.headers.get('host') ?? '';
  const publicProto = request.nextUrl.protocol.replace(':', '');
  forwardHeaders.set('x-forwarded-host', publicHost);
  forwardHeaders.set('x-forwarded-proto', publicProto);

  const hasBody = !['GET', 'HEAD'].includes(request.method);

  // Bound the wait for the app to *start* responding, so a hung app cannot
  // pin proxy connections forever. Cleared once headers arrive: streamed
  // bodies (SSE, large downloads) may legitimately run much longer. The
  // client's own disconnect also aborts the upstream request.
  const headersTimeout = new AbortController();
  const timer = setTimeout(() => headersTimeout.abort(), UPSTREAM_HEADERS_TIMEOUT_MS);
  const startedAt = performance.now();

  let upstream: Response;
  try {
    upstream = await fetch(targetUrl, {
      method: request.method,
      headers: forwardHeaders,
      body: hasBody ? request.body : undefined,
      signal: AbortSignal.any([request.signal, headersTimeout.signal]),
      // Relay redirects to the browser instead of following them here: a
      // followed redirect loses its Set-Cookie (login flows) and leaves the
      // browser on the old URL.
      redirect: 'manual',
      // duplex is required by Node.js fetch when body is a ReadableStream
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ...(hasBody && ({ duplex: 'half' } as any)),
    });
  } catch {
    // 499 for a visitor who gave up first (nginx's "client closed request"): not the app failing, so
    // not an error, but often the slowest loads, which the wait percentiles must still see.
    const status = request.signal.aborted ? 499 : headersTimeout.signal.aborted ? 504 : 502;
    recordPageView(request, { project: deployment.project, path: targetPath, status, startedAt });
    if (headersTimeout.signal.aborted) {
      return visitorError(request, 504, `The deployed app did not respond within ${UPSTREAM_HEADERS_TIMEOUT_MS / 1000}s.`,
        'Site not responding', 'Try again in a minute.');
    }
    return visitorError(request, 502, 'Failed to reach the deployed app. It may still be starting up.',
      'Site is starting up', 'Try again in a minute.');
  } finally {
    clearTimeout(timer);
  }

  // Forward response headers, filtering hop-by-hop and decompression artifacts
  const responseHeaders = new Headers();
  for (const [key, value] of upstream.headers.entries()) {
    const k = key.toLowerCase();
    if (!HOP_BY_HOP.has(k) && !STRIP_RESPONSE.has(k) && k !== 'set-cookie') {
      responseHeaders.set(key, value);
    }
  }
  const disposition = upstream.headers.get('content-disposition') ?? '';
  const savedAs = downloadName(disposition, path);
  const contentType = upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
  if (hasBlockedExtension(savedAs) || BLOCKED_DOWNLOAD_TYPES.has(contentType)) {
    await upstream.body?.cancel().catch(() => {});
    return blockedDownload();
  }
  const dispositionType = /^\s*attachment/i.test(disposition) ? 'attachment' : 'inline';
  responseHeaders.set('content-disposition', `${dispositionType}; filename*=UTF-8''${encodeURIComponent(savedAs)}`);
  // Set-Cookie is the one header that may legitimately repeat, so it is
  // appended one by one — `set` above would keep only the last. The platform's
  // own cookies are dropped: see isAuthSetCookie. Each line is split the way
  // Next splits it on the way out, so a comma-joined line cannot carry one past.
  for (const line of upstream.headers.getSetCookie()) {
    for (const cookie of splitCookiesString(line)) {
      if (!isAuthSetCookie(cookie)) responseHeaders.append('set-cookie', cookie);
    }
  }
  if (deployment.project.isPrivate) responseHeaders.set('cache-control', PRIVATE_CACHE_CONTROL);
  const location = upstream.headers.get('location');
  if (location && publicHost) {
    responseHeaders.set(
      'location',
      publicLocation(location, deployment.containerPort, `${publicProto}://${publicHost}`),
    );
  }

  recordPageView(request, { project: deployment.project, path: targetPath, status: upstream.status, startedAt });

  return meterResponse(deployment.projectId, request, new NextResponse(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  }));
}

export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
export const HEAD = handler;
export const OPTIONS = handler;
