/**
 * The page script static sites get at deploy (and container sites can add by hand), served by the
 * proxy at /_entrify/a.js. It adds what the proxy cannot see: views on client-side route changes,
 * active time and scroll depth, outbound links, downloads and custom events. It stores nothing but the
 * owner's own opt-out flag, and sends to /_entrify/e on the same origin (src/lib/site-events.ts).
 * The first view of a page is not sent: the proxy already counted it.
 */

import { createHash } from 'crypto';
import { NextResponse } from 'next/server';

// String.raw keeps the regex backslashes. Plain ES5, so it runs wherever the site does.
export const ANALYTICS_SCRIPT = String.raw`(function () {
  var w = window, d = document, n = navigator, l = location, E = '/_entrify/e';
  // _v marks this script: an element with id="entrify" or the page's own stub is not it.
  var stub = w.entrify;
  if (stub && stub._v) return;
  // A no-op until enabled below, so a page's own entrify.track calls never throw for opted-out visitors.
  w.entrify = { _v: 1, track: function () {} };
  try {
    var q = new URLSearchParams(l.search).get('entrify_ignore'), ls = w.localStorage;
    if (q === '1') ls.setItem('entrify_ignore', '1');
    if (q === '0') ls.removeItem('entrify_ignore');
    if (ls.getItem('entrify_ignore')) return;
  } catch (e) {}
  if (n.globalPrivacyControl) return;

  function send(b) {
    b.p = (b.p || l.pathname).slice(0, 500);
    var s = JSON.stringify(b);
    try { if (n.sendBeacon && n.sendBeacon(E, s)) return; } catch (e) {}
    try { fetch(E, { method: 'POST', body: s, keepalive: true }); } catch (e) {}
  }

  var path = l.pathname, active = 0, input = Date.now(), depth = 0;
  function measure() {
    var h = d.documentElement.scrollHeight - w.innerHeight;
    depth = Math.max(depth, h > 0 ? Math.min(100, Math.round(w.scrollY / h * 100)) : 100);
  }
  measure();
  setInterval(function () {
    if (!d.hidden && Date.now() - input < 30000) active = Math.min(active + 5000, 1800000);
  }, 5000);
  ['mousemove', 'mousedown', 'keydown', 'touchstart', 'wheel', 'scroll'].forEach(function (t) {
    w.addEventListener(t, function () { input = Date.now(); if (t === 'scroll') measure(); }, { passive: true, capture: true });
  });
  function flush() {
    if (active) send({ t: 'engagement', p: path, a: active, s: depth });
    active = 0;
  }
  d.addEventListener('visibilitychange', function () { if (d.hidden) flush(); });
  w.addEventListener('pagehide', flush);

  function route() {
    if (l.pathname === path) return;
    flush();
    path = l.pathname; depth = 0; input = Date.now();
    send({ t: 'view' });
    setTimeout(measure, 1000);
  }
  ['pushState', 'replaceState'].forEach(function (m) {
    var orig = history[m];
    history[m] = function () { var r = orig.apply(this, arguments); route(); return r; };
  });
  w.addEventListener('popstate', route);

  // Characters the server does not accept in names become _, so the event is kept, not dropped.
  function clean(s) { return String(s).replace(/[^A-Za-z0-9 _.:\/-]/g, '_').slice(0, 50) || '_'; }
  function track(name, props) {
    var o = {};
    Object.keys(props || {}).slice(0, 5).forEach(function (k) { o[clean(k)] = String(props[k]).slice(0, 100); });
    send({ t: 'event', n: clean(name), d: o });
  }
  w.entrify.track = track;
  // Calls a page queued before the script loaded: window.entrify = { q: [[name, props]] }.
  if (stub && stub.q && stub.q.forEach) stub.q.forEach(function (c) { track(c[0], c[1]); });

  var FILE = /\.(pdf|zip|rar|7z|gz|tgz|tar|csv|txt|rtf|docx?|xlsx?|pptx?|odt|ods|epub|mp3|wav|mp4|mov|avi|mkv|webm)$/i;
  d.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target : null;
    var el = t && t.closest('[data-entrify-event]');
    if (el) track(el.getAttribute('data-entrify-event'));
    var a = t && t.closest('a[href]');
    if (!a || !/^https?:$/.test(a.protocol)) return;
    if (a.host !== l.host) track('Outbound link', { url: a.hostname });
    else if (FILE.test(a.pathname)) track('File download', { file: a.pathname.split('/').pop() });
  }, true);
})();
`;

/** Changes whenever the script does, so the script can be cached for good under each version. */
export const ANALYTICS_SCRIPT_VERSION = createHash('sha256').update(ANALYTICS_SCRIPT).digest('hex').slice(0, 10);

/** The tag deploys add to each page. Matched on '/_entrify/a.js' so a page that has one already is left alone. */
export const ANALYTICS_SCRIPT_TAG = `<script defer src="/_entrify/a.js?v=${ANALYTICS_SCRIPT_VERSION}"></script>`;

export function analyticsScriptResponse(version: string | null): NextResponse {
  return new NextResponse(ANALYTICS_SCRIPT, {
    headers: {
      'Content-Type': 'text/javascript; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      // An unversioned or stale URL is cached briefly, so it picks up the next version.
      'Cache-Control': version === ANALYTICS_SCRIPT_VERSION ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
    },
  });
}
