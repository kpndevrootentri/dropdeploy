import { gzipSync } from 'zlib';
import { JSDOM } from 'jsdom';
import { ANALYTICS_SCRIPT, ANALYTICS_SCRIPT_TAG, ANALYTICS_SCRIPT_VERSION } from '@/lib/analytics-script';

type Sent = Record<string, unknown>;

const windows: { close: () => void }[] = [];
afterEach(() => { windows.splice(0).forEach((w) => w.close()); });

/** The script on a fresh page (its own window, so runs never share listeners), and what it sent. */
function run(url = 'https://shop.app.test/', { gpc = false, ignored = false, body = '', before = '' } = {}) {
  const dom = new JSDOM(`<!DOCTYPE html><html><head></head><body>${body}</body></html>`, { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window as unknown as Window & { Event: typeof Event; eval: (code: string) => void; entrify?: { track: (n: string, p?: object) => void } };
  windows.push(dom.window);
  const sent: Sent[] = [];
  Object.defineProperty(win.navigator, 'sendBeacon', { value: (_: string, data: string) => { sent.push(JSON.parse(data)); return true; } });
  Object.defineProperty(win.navigator, 'globalPrivacyControl', { value: gpc });
  if (ignored) win.localStorage.setItem('entrify_ignore', '1');
  // The active-time ticker, run by hand.
  let tick = () => {};
  win.setInterval = ((fn: () => void) => { tick = fn; return 0; }) as typeof win.setInterval;
  if (before) win.eval(before);
  win.eval(ANALYTICS_SCRIPT);
  return { win, sent, tick: () => tick() };
}

it('stays small and is versioned by its content', () => {
  expect(gzipSync(ANALYTICS_SCRIPT).length).toBeLessThan(2048);
  expect(ANALYTICS_SCRIPT_TAG).toBe(`<script defer src="/_entrify/a.js?v=${ANALYTICS_SCRIPT_VERSION}"></script>`);
});

it('sends a view on a client-side route change but not for the first load', () => {
  const { win, sent } = run();
  expect(sent).toEqual([]);
  win.history.pushState(null, '', '/pricing');
  win.history.replaceState(null, '', '/pricing'); // same path: not a new view
  expect(sent).toEqual([{ t: 'view', p: '/pricing' }]);
});

it('sends custom events with at most 5 props, values cut to 100 characters', () => {
  const { win, sent } = run();
  win.entrify!.track('Plan chosen', { a: 'x'.repeat(150), b: 1, c: 2, d: 3, e: 4, f: 5 });
  expect(sent[0]).toMatchObject({ t: 'event', n: 'Plan chosen', p: '/' });
  const props = sent[0].d as Record<string, string>;
  expect(Object.keys(props)).toEqual(['a', 'b', 'c', 'd', 'e']);
  expect(props.a).toHaveLength(100);
});

it('tracks data-entrify-event clicks, outbound links and downloads', () => {
  const { win, sent } = run('https://shop.app.test/', {
    body: `<button data-entrify-event="Signup"><span id="inner">Go</span></button>
      <a id="out" href="https://example.com/page">Out</a>
      <a id="file" href="/files/report.pdf">PDF</a>
      <a id="local" href="/about">About</a>`,
  });
  for (const id of ['inner', 'out', 'file', 'local']) {
    const el = win.document.getElementById(id)!;
    el.addEventListener('click', (e) => e.preventDefault());
    el.click();
  }
  expect(sent.map(({ n, d }) => [n, d])).toEqual([
    ['Signup', {}],
    ['Outbound link', { url: 'example.com' }],
    ['File download', { file: 'report.pdf' }],
  ]);
});

it('sends active time and scroll depth when the page is hidden', () => {
  const { win, sent, tick } = run();
  tick(); tick(); tick(); // three 5 s ticks, the visitor active and the tab visible
  win.dispatchEvent(new win.Event('pagehide'));
  win.dispatchEvent(new win.Event('pagehide')); // nothing new to send
  expect(sent).toEqual([{ t: 'engagement', p: '/', a: 15_000, s: 100 }]);
});

it('does nothing under Global Privacy Control', () => {
  const { win, sent } = run('https://shop.app.test/', { gpc: true });
  win.history.pushState(null, '', '/next');
  win.entrify!.track('Signup'); // the page's own calls must not throw
  expect(sent).toEqual([]);
});

it('?entrify_ignore=1 turns it off in this browser and ?entrify_ignore=0 back on', () => {
  const off = run('https://shop.app.test/?entrify_ignore=1');
  expect(off.win.localStorage.getItem('entrify_ignore')).toBe('1');
  off.win.entrify!.track('Signup');
  expect(off.sent).toEqual([]);
  const on = run('https://shop.app.test/?entrify_ignore=0', { ignored: true });
  expect(on.win.localStorage.getItem('entrify_ignore')).toBeNull();
  on.win.entrify!.track('Signup');
  expect(on.sent).toEqual([{ t: 'event', n: 'Signup', d: {}, p: '/' }]);
});

it('replaces unaccepted characters in names and keys with _ instead of losing the event', () => {
  const { win, sent } = run();
  win.entrify!.track('Café <b>', { 'plan[id]': 'pro' });
  expect(sent).toEqual([{ t: 'event', n: 'Caf_ _b_', d: { plan_id_: 'pro' }, p: '/' }]);
});

it('is not fooled by an element with id="entrify", and replays a stub queue', () => {
  const { win, sent } = run('https://shop.app.test/', {
    body: '<div id="entrify"></div>',
    before: "window.entrify = { q: [['Early', { a: 1 }]] };",
  });
  expect(sent).toEqual([{ t: 'event', n: 'Early', d: { a: '1' }, p: '/' }]);
  win.entrify!.track('Later');
  expect(sent).toHaveLength(2);

  const el = run('https://shop.app.test/', { body: '<div id="entrify"></div>' });
  el.win.entrify!.track('Signup');
  expect(el.sent).toHaveLength(1);
});

it('runs once per page', () => {
  const { win, sent } = run();
  win.eval(ANALYTICS_SCRIPT);
  win.history.pushState(null, '', '/next');
  expect(sent).toEqual([{ t: 'view', p: '/next' }]);
});
