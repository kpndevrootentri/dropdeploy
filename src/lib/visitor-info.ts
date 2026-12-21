/**
 * What a page view says about its visitor, read from the request alone: browser, OS, where they came
 * from and campaign tags. Pure and synchronous, so the proxy can run it on every navigation.
 */

import { isbot } from 'isbot';

/** First match wins: Edge, Samsung and Opera also say Chrome and Safari, and Chrome also says Safari. */
const BROWSERS: [string, RegExp][] = [
  ['Edge', /\bEdg(?:e|A|iOS)?\//],
  ['Samsung', /\bSamsungBrowser\//],
  ['Opera', /\bOPR\/|\bOpera\b/],
  ['Firefox', /\b(?:Firefox|FxiOS)\//],
  ['Chrome', /\b(?:Chrome|CriOS)\//],
  ['Safari', /\bSafari\//],
];

/** iOS before macOS and Android before Linux: their user agents mention both. */
const OSES: [string, RegExp][] = [
  ['iOS', /\b(?:iPhone|iPad|iPod)\b/],
  ['Android', /\bAndroid\b/],
  ['Windows', /\bWindows\b/],
  ['macOS', /\bMac OS X\b|\bMacintosh\b/],
  ['Linux', /\bLinux\b/],
];

const SEARCH = ['google', 'bing', 'duckduckgo', 'yahoo', 'yandex', 'baidu', 'ecosia'];
const SOCIAL = ['facebook', 'instagram', 'linkedin', 'x.com', 't.co', 'twitter', 'youtube', 'reddit', 'whatsapp', 'telegram', 'pinterest'];

export type Channel = 'direct' | 'search' | 'social' | 'referral' | 'campaign';
export interface Utm { utmSource: string | null; utmMedium: string | null; utmCampaign: string | null }

export function deviceOf(ua: string): 'mobile' | 'desktop' | 'bot' | 'unknown' {
  if (!ua) return 'unknown';
  if (isbot(ua)) return 'bot';
  return /mobile|android|iphone|ipad/i.test(ua) ? 'mobile' : 'desktop';
}

export function browserOf(ua: string): string {
  return BROWSERS.find(([, re]) => re.test(ua))?.[0] ?? 'other';
}

/** Sec-CH-UA-Platform (Chromium sends it, quoted) is more reliable than the frozen user agent. */
export function osOf(ua: string, platformHint: string | null): string {
  const hinted = platformHint?.replace(/"/g, '').trim();
  if (hinted && OSES.some(([name]) => name === hinted)) return hinted;
  return OSES.find(([, re]) => re.test(ua))?.[0] ?? 'other';
}

export function utmOf(params: URLSearchParams): Utm {
  const get = (name: string) => {
    const value = params.get(name)?.trim();
    if (!value) return null;
    return isEmail(value) ? '[email]' : value.slice(0, 100);
  };
  return { utmSource: get('utm_source'), utmMedium: get('utm_medium'), utmCampaign: get('utm_campaign') };
}

/** A dotted name (x.com) matches the host or its subdomains; a bare one (google) any label, so google.co.in counts. */
function hostIs(host: string, name: string): boolean {
  return name.includes('.') ? host === name || host.endsWith(`.${name}`) : host.split('.').includes(name);
}

/** `refererHost` is lowercased; `ownHost` is the host the visitor asked for. */
export function channelOf(refererHost: string | null, ownHost: string | null, utm: Utm): Channel {
  if (utm.utmSource || utm.utmMedium || utm.utmCampaign) return 'campaign';
  if (!refererHost || refererHost === ownHost) return 'direct';
  if (SEARCH.some((name) => hostIs(refererHost, name))) return 'search';
  if (SOCIAL.some((name) => hostIs(refererHost, name))) return 'social';
  return 'referral';
}

/** Anchored and behind an includes('@') check: an unanchored pattern backtracks quadratically on long input. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
const isEmail = (value: string) => value.includes('@') && EMAIL.test(value);
const MAX_PATH = 2048;

/** Path segments holding an email address become "[email]", so a visitor's address is never stored. Long paths are cut to 2048 characters. */
export function redactPath(path: string): string {
  return path.slice(0, MAX_PATH).split('/').map((segment) => (isEmail(segment) ? '[email]' : segment)).join('/');
}

/** An http(s) link for a stored referrer (a host, or a full URL on old rows); null for anything else. */
export function referrerHref(value: string): string | null {
  try {
    const url = new URL(value.includes('://') ? value : `https://${value}`);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}
