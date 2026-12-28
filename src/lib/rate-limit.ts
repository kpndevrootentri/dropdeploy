import { NextResponse, type NextRequest } from 'next/server';

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const ENV_VAR_WINDOW_MS = 60_000; // 1 minute
const ENV_VAR_MAX_REQUESTS = 60; // 60 requests per minute per user
const ENV_VAR_IMPORT_MAX = 600; // 600 variables imported from .env files per minute per user

const WEBHOOK_WINDOW_MS = 60_000; // 1 minute
const WEBHOOK_MAX_REQUESTS = 60; // 60 deliveries per minute per source

// NOTE: this store is in-memory and per-process. It does NOT span multiple
// instances or survive a restart. Fine for a single-instance deployment; if
// Entrify is scaled horizontally, back this with Redis (getRedisConnection).
const store = new Map<string, RateLimitEntry>();

// Periodically clean expired entries to prevent memory leaks.
// unref() so this timer never by itself keeps the process alive: a long-lived
// server ignores it, while a short-lived one (a test run, a script) can still
// exit instead of hanging on the sweep.
const sweep = setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of store) {
    if (now > entry.resetAt) {
      store.delete(key);
    }
  }
}, 60_000);
sweep.unref?.();

/**
 * Generic in-memory fixed-window rate limiter. An allowed request adds `cost` to the window's
 * count (1 by default, so `max` counts requests); once the count reaches `max`, requests are
 * refused and add nothing. So a request costing more than 1 can take the count past `max`.
 * Returns a 429 NextResponse (with `message`, if given) when refused, or null if allowed.
 * `message` may be a function of the seconds until the window resets, to tell people when to retry.
 */
export function checkRateLimit(
  key: string,
  opts: { windowMs: number; max: number; message?: string | ((retryAfterSeconds: number) => string) },
  cost = 1,
): NextResponse | null {
  const now = Date.now();
  let entry = store.get(key);

  if (!entry || now > entry.resetAt) {
    entry = { count: 0, resetAt: now + opts.windowMs };
    store.set(key, entry);
  }

  if (entry.count >= opts.max) {
    const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
    return NextResponse.json(
      {
        success: false,
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message:
            typeof opts.message === 'function'
              ? opts.message(retryAfter)
              : opts.message ?? 'Too many requests. Please try again later.',
        },
      },
      {
        status: 429,
        headers: { 'Retry-After': String(retryAfter) },
      },
    );
  }

  entry.count += cost;
  return null;
}

/**
 * checkRateLimit for a cost only known later: holds `cost` now, and `refund` gives back the unused
 * part. A refund only ever reaches the window the hold was taken in: a later window is a new entry.
 */
export function holdRateLimit(
  key: string,
  opts: Parameters<typeof checkRateLimit>[1],
  cost: number,
): { refused: NextResponse } | { refused: null; refund: (amount: number) => void } {
  const refused = checkRateLimit(key, opts, cost);
  if (refused) return { refused };
  const entry = store.get(key)!;
  return { refused: null, refund: (amount) => { entry.count = Math.max(0, entry.count - amount); } };
}

/** Rate limit env var API endpoints — 60 req/min/user. */
export function checkEnvVarRateLimit(userId: string): NextResponse | null {
  return checkRateLimit(`env-var:${userId}`, { windowMs: ENV_VAR_WINDOW_MS, max: ENV_VAR_MAX_REQUESTS });
}

/**
 * Rate limit .env imports by the variables they write — 600/min/user. Each one is an encrypted
 * upsert and an audit row. A key of its own, so an import does not use up the panel's list refresh.
 */
export function checkEnvVarImportRateLimit(userId: string, count: number): NextResponse | null {
  return checkRateLimit(`env-var-import:${userId}`, { windowMs: ENV_VAR_WINDOW_MS, max: ENV_VAR_IMPORT_MAX }, count);
}

/** Rate limit the public webhook endpoint — 60 deliveries/min keyed by source (IP/repo). */
export function checkWebhookRateLimit(source: string): NextResponse | null {
  return checkRateLimit(`webhook:${source}`, { windowMs: WEBHOOK_WINDOW_MS, max: WEBHOOK_MAX_REQUESTS });
}

const DOMAIN_MUTATION_WINDOW_MS = 60_000; // 1 minute
const DOMAIN_MUTATION_MAX = 20; // 20 add/patch calls per minute per user

const DOMAIN_VERIFY_WINDOW_MS = 60_000; // 1 minute
const DOMAIN_VERIFY_MAX = 6; // 6 manual DNS checks per minute per user

const TLS_ASK_WINDOW_MS = 60_000; // 1 minute
const TLS_ASK_MAX = 5; // matches Caddy's own on-demand burst

/** Rate limit custom-domain add/update — 20 req/min/user. */
export function checkDomainMutationRateLimit(userId: string): NextResponse | null {
  return checkRateLimit(`domain:${userId}`, {
    windowMs: DOMAIN_MUTATION_WINDOW_MS,
    max: DOMAIN_MUTATION_MAX,
  });
}

/**
 * Rate limit manual DNS verification — 6 req/min/user.
 * Tighter than the other mutations because each call fans out to several
 * outbound DNS queries against a hostname the user chose.
 */
export function checkDomainVerifyRateLimit(userId: string): NextResponse | null {
  return checkRateLimit(`domain-verify:${userId}`, {
    windowMs: DOMAIN_VERIFY_WINDOW_MS,
    max: DOMAIN_VERIFY_MAX,
  });
}

/**
 * Rate limit the Caddy ask endpoint, keyed by the hostname being asked about.
 * Bounds how fast a single hostname can drive certificate orders, which is what
 * protects the shared Let's Encrypt quota.
 */
export function checkTlsAskRateLimit(hostname: string): NextResponse | null {
  return checkRateLimit(`tls-ask:${hostname.toLowerCase()}`, {
    windowMs: TLS_ASK_WINDOW_MS,
    max: TLS_ASK_MAX,
  });
}

/**
 * The client IP, as set by the TLS edge.
 *
 * `X-Real-IP` is written by Caddy (and nginx) from the connection's own peer
 * address, overwriting anything the client sent, whereas the first
 * `X-Forwarded-For` entry is whatever the client chose to put there. The app
 * listens on loopback only, so the edge is the only way in and the header
 * cannot be forged by connecting to the app directly.
 */
export function getClientIp(req: NextRequest): string {
  return req.headers.get('x-real-ip')?.trim() || 'unknown';
}

const LOGIN_IP_WINDOW_MS = 60_000; // 1 minute
const LOGIN_IP_MAX = 20; // 20 attempts per minute per IP

const LOGIN_ACCOUNT_WINDOW_MS = 15 * 60_000; // 15 minutes
const LOGIN_ACCOUNT_MAX = 20; // 20 attempts per 15 minutes per account

const REGISTER_WINDOW_MS = 60 * 60_000; // 1 hour
const REGISTER_MAX = 5; // 5 sign-ups per hour per IP
const JOIN_REGISTER_MAX = 60; // 60 sign-ups per hour per IP with a batch join code

const PASSWORD_CHANGE_WINDOW_MS = 15 * 60_000; // 15 minutes
const PASSWORD_CHANGE_MAX = 10; // 10 attempts per 15 minutes per user

/**
 * Rate limit password sign-in (browser login and CLI token) — per IP, to slow
 * credential stuffing, and per account, to slow guessing one password from
 * many IPs. The per-account cap is deliberately loose: every attempt counts,
 * so a tight one would let anyone lock a user out by failing on purpose.
 */
export function checkLoginRateLimit(ip: string, email: string): NextResponse | null {
  return (
    checkRateLimit(`login-ip:${ip}`, { windowMs: LOGIN_IP_WINDOW_MS, max: LOGIN_IP_MAX }) ??
    checkRateLimit(`login-account:${email.trim().toLowerCase()}`, {
      windowMs: LOGIN_ACCOUNT_WINDOW_MS,
      max: LOGIN_ACCOUNT_MAX,
    })
  );
}

const FORGOT_PASSWORD_IP_WINDOW_MS = 60 * 60_000; // 1 hour
const FORGOT_PASSWORD_IP_MAX = 10; // 10 requests per hour per IP
// Per day, not per hour: hourly, one inbox could get 72 a day, and a few known
// addresses could use up the global daily cap and stop reset emails for everyone.
const FORGOT_PASSWORD_ACCOUNT_WINDOW_MS = 24 * 60 * 60_000; // 1 day
const FORGOT_PASSWORD_ACCOUNT_MAX = 5; // 5 reset emails per day per address

/**
 * Rate limit forgot-password requests — per IP, and per address so nobody can
 * flood one inbox. The per-address count includes unknown addresses, so a 429
 * says nothing about which accounts exist. A separate, global daily count in
 * InviteService.requestReset caps the total.
 */
export function checkForgotPasswordRateLimit(ip: string, email: string): NextResponse | null {
  return (
    checkRateLimit(`forgot-ip:${ip}`, { windowMs: FORGOT_PASSWORD_IP_WINDOW_MS, max: FORGOT_PASSWORD_IP_MAX }) ??
    checkRateLimit(`forgot-account:${email.trim().toLowerCase()}`, {
      windowMs: FORGOT_PASSWORD_ACCOUNT_WINDOW_MS,
      max: FORGOT_PASSWORD_ACCOUNT_MAX,
    })
  );
}

/** Rate limit account registration — 5 per hour per IP. */
export function checkRegisterRateLimit(ip: string): NextResponse | null {
  return checkRateLimit(`register:${ip}`, { windowMs: REGISTER_WINDOW_MS, max: REGISTER_MAX });
}

/**
 * Sign-up through a batch join link — 60 per hour per IP. A whole classroom
 * joins from one school network, so the 5-per-IP limit would lock most of it
 * out; the join code itself is too long to guess.
 */
export function checkJoinRegisterRateLimit(ip: string): NextResponse | null {
  return checkRateLimit(`register-join:${ip}`, { windowMs: REGISTER_WINDOW_MS, max: JOIN_REGISTER_MAX });
}

/** Rate limit password changes, which verify the current password — 10 per 15 min per user. */
export function checkPasswordChangeRateLimit(userId: string): NextResponse | null {
  return checkRateLimit(`password-change:${userId}`, {
    windowMs: PASSWORD_CHANGE_WINDOW_MS,
    max: PASSWORD_CHANGE_MAX,
  });
}

const TERMINAL_WINDOW_MS = 60_000; // 1 minute
const TERMINAL_MAX = 30; // 30 commands per minute per user

/** Rate limit container terminal commands — 30/min/user. Each one is a docker exec. */
export function checkTerminalRateLimit(userId: string): NextResponse | null {
  return checkRateLimit(`terminal:${userId}`, { windowMs: TERMINAL_WINDOW_MS, max: TERMINAL_MAX });
}

const ANALYTICS_EVENT_WINDOW_MS = 60_000; // 1 minute
const ANALYTICS_EVENT_MAX = 60; // 60 events per minute per IP

/** Rate limit the anonymous analytics endpoint — 60 events/min/IP. */
export function checkAnalyticsEventRateLimit(ip: string): NextResponse | null {
  return checkRateLimit(`analytics-event:${ip}`, {
    windowMs: ANALYTICS_EVENT_WINDOW_MS,
    max: ANALYTICS_EVENT_MAX,
  });
}

const ACCESS_GRANT_WINDOW_MS = 60_000; // 1 minute
const ACCESS_GRANT_MAX = 20; // 20 grants per minute per user

/**
 * Rate limit private-URL access grants — 20/min/user. Granting by email says
 * whether that address has an account, so this also caps how fast a signed-in
 * user can probe the user list.
 */
export function checkAccessGrantRateLimit(userId: string): NextResponse | null {
  return checkRateLimit(`access-grant:${userId}`, { windowMs: ACCESS_GRANT_WINDOW_MS, max: ACCESS_GRANT_MAX });
}

const NOTIFICATION_HOOK_WINDOW_MS = 60_000; // 1 minute
const NOTIFICATION_HOOK_MAX = 10; // 10 per minute per user

/** Rate limit adding notification hooks — 10/min/user. Each one sends a ping to a URL the user chose. */
export function checkNotificationHookRateLimit(userId: string): NextResponse | null {
  return checkRateLimit(`notification-hook:${userId}`, { windowMs: NOTIFICATION_HOOK_WINDOW_MS, max: NOTIFICATION_HOOK_MAX });
}

const TOUR_END_WINDOW_MS = 60_000; // 1 minute
const TOUR_END_MAX = 10; // 10 per minute per user

/**
 * Rate limit recording how the dashboard tour ended — 10/min/user. Each call
 * writes a platform_events row, and a person ends a tour a few times at most.
 * Per user rather than per IP: a class behind one NAT must not share a bucket.
 */
export function checkTourEndRateLimit(userId: string): NextResponse | null {
  return checkRateLimit(`tour-end:${userId}`, { windowMs: TOUR_END_WINDOW_MS, max: TOUR_END_MAX });
}

const BRANCH_LOOKUP_WINDOW_MS = 60_000; // 1 minute
const BRANCH_LOOKUP_MAX = 30; // 30 lookups per minute per user

/** Rate limit repo branch lookups — 30/min/user. Each one makes up to 4 calls to GitHub or GitLab. */
export function checkBranchLookupRateLimit(userId: string): NextResponse | null {
  return checkRateLimit(`branch-lookup:${userId}`, { windowMs: BRANCH_LOOKUP_WINDOW_MS, max: BRANCH_LOOKUP_MAX });
}

const DEPLOY_TRIGGER_WINDOW_MS = 60 * 60_000; // 1 hour
const DEPLOY_TRIGGER_MAX = 20; // 20 deployments per hour per user
const WEBHOOK_DEPLOY_MAX = 30; // 30 push deployments per hour per project
const WEBHOOK_OWNER_DEPLOY_MAX = 60; // 60 push deployments per hour per owner, across all their projects

/** "Try again in 12 minutes.", or in hours when it is more than an hour away. */
function retryIn(seconds: number): string {
  const [count, unit] = seconds > 3600 ? [Math.ceil(seconds / 3600), 'hour'] : [Math.max(1, Math.ceil(seconds / 60)), 'minute'];
  return `Try again in ${count} ${unit}${count === 1 ? '' : 's'}.`;
}

/**
 * Rate limit queuing a deployment (deploy, retry, rollback) — 20/hour/user, so one person or a
 * looping script cannot flood the shared build host. Admins (CONTRIBUTOR) are exempt.
 */
export function checkDeployRateLimit(session: { userId: string; role: string }): NextResponse | null {
  if (session.role === 'CONTRIBUTOR') return null;
  return checkRateLimit(`deploy:${session.userId}`, {
    windowMs: DEPLOY_TRIGGER_WINDOW_MS,
    max: DEPLOY_TRIGGER_MAX,
    message: (s) => `Deployment limit reached: you can start ${DEPLOY_TRIGGER_MAX} deployments per hour. ${retryIn(s)}`,
  });
}

/** Rate limit GitHub push deployments — 30/hour per project, whoever owns it. */
export function checkWebhookDeployRateLimit(projectId: string): NextResponse | null {
  return checkRateLimit(`webhook-deploy:${projectId}`, {
    windowMs: DEPLOY_TRIGGER_WINDOW_MS,
    max: WEBHOOK_DEPLOY_MAX,
    message: (s) => `Push deployment limit reached: ${WEBHOOK_DEPLOY_MAX} per hour per project. ${retryIn(s)}`,
  });
}

/**
 * Rate limit GitHub push deployments per owner — 60/hour across all their projects, so a push loop
 * can't multiply the per-project limit by the number of projects following one repo. Admins (CONTRIBUTOR) are exempt.
 */
export function checkWebhookOwnerDeployRateLimit(owner: { userId: string; role: string }): NextResponse | null {
  if (owner.role === 'CONTRIBUTOR') return null;
  return checkRateLimit(`webhook-deploy-owner:${owner.userId}`, {
    windowMs: DEPLOY_TRIGGER_WINDOW_MS,
    max: WEBHOOK_OWNER_DEPLOY_MAX,
    message: (s) => `Push deployment limit reached: ${WEBHOOK_OWNER_DEPLOY_MAX} per hour across all your projects. ${retryIn(s)}`,
  });
}

const ABUSE_REPORT_WINDOW_MS = 60 * 60_000; // 1 hour
const ABUSE_REPORT_MAX = 5; // 5 reports per hour per IP
const ABUSE_REPORT_ALL_WINDOW_MS = 24 * 60 * 60_000; // 1 day
// 30 reports a day from everyone together. Each emails every admin, and those emails share the platform
// quota with invites and password resets, so a spread of IPs must not be able to use it all up.
const ABUSE_REPORT_ALL_MAX = 30;

/** Rate limit the public abuse report form — 5 requests/hour/IP, whether or not they are valid. */
export function checkAbuseReportRateLimit(ip: string): NextResponse | null {
  return checkRateLimit(`abuse-report:${ip}`, {
    windowMs: ABUSE_REPORT_WINDOW_MS,
    max: ABUSE_REPORT_MAX,
    message: (s) => `Too many reports from your network. ${retryIn(s)}`,
  });
}

/**
 * Rate limit abuse reports across all IPs — 30/day. Hold it only for a report about to be emailed, and
 * refund it when the email fails, so junk, trapped bots and an email outage cannot use up the day.
 */
export function holdAbuseReportDailyLimit(): ReturnType<typeof holdRateLimit> {
  return holdRateLimit(
    'abuse-report:all',
    {
      windowMs: ABUSE_REPORT_ALL_WINDOW_MS,
      max: ABUSE_REPORT_ALL_MAX,
      message: (s) => `Too many reports have been sent today. ${retryIn(s)}`,
    },
    1,
  );
}

const DATABASE_MUTATION_WINDOW_MS = 60_000; // 1 minute
const DATABASE_MUTATION_MAX = 20; // 20 per minute per user

/** Rate limit turning on the database and creating collections — 20/min/user. Each one changes the shared PocketBase schema. */
export function checkDatabaseMutationRateLimit(userId: string): NextResponse | null {
  return checkRateLimit(`database:${userId}`, { windowMs: DATABASE_MUTATION_WINDOW_MS, max: DATABASE_MUTATION_MAX });
}
