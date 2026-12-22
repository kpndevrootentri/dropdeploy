import { browserOf, channelOf, osOf, redactPath, referrerHref, utmOf } from '@/lib/visitor-info';
import { updateProjectSchema } from '@/validators/project.validator';

const UA = {
  chrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0',
  safariIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1',
  firefoxMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.1; rv:120.0) Gecko/20100101 Firefox/120.0',
  samsung: 'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0.0.0 Mobile Safari/537.36',
  opera: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 OPR/106.0.0.0',
};

it('names the browser and OS, preferring the platform hint', () => {
  expect(Object.values(UA).map(browserOf)).toEqual(['Chrome', 'Edge', 'Safari', 'Firefox', 'Samsung', 'Opera']);
  expect(Object.values(UA).map((ua) => osOf(ua, null))).toEqual(['Windows', 'Windows', 'iOS', 'macOS', 'Android', 'Linux']);
  expect(osOf(UA.chrome, '"macOS"')).toBe('macOS');
  expect(osOf(UA.chrome, '"Unknown"')).toBe('Windows');
  expect([browserOf('curl/8'), osOf('curl/8', null)]).toEqual(['other', 'other']);
});

it('sorts referrers into channels, with campaign tags winning', () => {
  const none = utmOf(new URLSearchParams());
  expect(channelOf(null, 'shop.test', none)).toBe('direct');
  expect(channelOf('shop.test', 'shop.test', none)).toBe('direct');
  expect(channelOf('www.google.co.in', 'shop.test', none)).toBe('search');
  expect(channelOf('duckduckgo.com', 'shop.test', none)).toBe('search');
  expect(channelOf('t.co', 'shop.test', none)).toBe('social');
  expect(channelOf('m.youtube.com', 'shop.test', none)).toBe('social');
  // "x.com" must not match any host ending in x.com.
  expect(channelOf('netflix.com', 'shop.test', none)).toBe('referral');
  expect(channelOf('blog.example', 'shop.test', none)).toBe('referral');
  expect(channelOf('www.google.com', 'shop.test', utmOf(new URLSearchParams('utm_medium=email')))).toBe('campaign');
});

it('trims campaign tags to 100 characters and drops empty ones', () => {
  expect(utmOf(new URLSearchParams(`utm_source=%20news%20&utm_medium=&utm_campaign=${'a'.repeat(120)}`)))
    .toEqual({ utmSource: 'news', utmMedium: null, utmCampaign: 'a'.repeat(100) });
});

it('stores an email address in a campaign tag as [email]', () => {
  expect(utmOf(new URLSearchParams('utm_source=jane.doe%40mail.com&utm_medium=email'))).toEqual({ utmSource: '[email]', utmMedium: 'email', utmCampaign: null });
});

it('redacts path segments holding an email address', () => {
  expect(redactPath('/users/jane.doe@mail.co.uk/edit')).toBe('/users/[email]/edit');
  expect(redactPath('/to:a@b.io')).toBe('/[email]');
  expect(redactPath('/@handle/posts')).toBe('/@handle/posts');
  expect(redactPath('/')).toBe('/');
});

it('redacts long paths fast and cuts them to 2048 characters', () => {
  const long = `/${'a.'.repeat(10_000)}`;
  const started = performance.now();
  expect(redactPath(long)).toBe(long.slice(0, 2048));
  expect(redactPath(`/${'x'.repeat(20_000)}@`)).toBe(`/${'x'.repeat(2047)}`);
  // Uncapped: a 20k-character tag with an @ but no address still checks in linear time.
  expect(utmOf(new URLSearchParams(`utm_source=a%40${'b.'.repeat(10_000)}!`)).utmSource).toHaveLength(100);
  expect(performance.now() - started).toBeLessThan(50);
});

it('links referrers over http(s) only', () => {
  expect(referrerHref('news.example')).toBe('https://news.example/');
  expect(referrerHref('http://old.example/path')).toBe('http://old.example/path');
  expect(referrerHref('javascript:alert(1)')).toBeNull();
  expect(referrerHref('android-app://com.google.android.gm/')).toBeNull();
  expect(referrerHref('not a host')).toBeNull();
});

it('accepts only the three analytics modes', () => {
  expect(updateProjectSchema.safeParse({ analytics: 'server' }).success).toBe(true);
  expect(updateProjectSchema.safeParse({ analytics: 'everything' }).success).toBe(false);
});
