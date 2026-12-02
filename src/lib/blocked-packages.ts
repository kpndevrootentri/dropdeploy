/**
 * Built-in blocklist of packages with documented malicious behaviour, plus
 * torrent clients and crypto miners, which the Acceptable Use Policy forbids.
 * Entries are lower-cased. Compromised, typosquat and malicious names are checked
 * only in their own ecosystem (PyPI's `crypt` is not npm's `crypt`); the abuse
 * groups (miners, torrent clients, stealers, botnets) are checked in both.
 *
 * Sources: npm security advisories, PyPI malware reports, Snyk/Sonatype
 * research, npm blog "typosquatting research" (2017), Socket.dev threat
 * feed, and OSV / NVD CVE database.
 *
 * Admins add and allow names on the admin Packages page (PackageRule rows);
 * the BLOCKED_PACKAGES / ALLOWED_PACKAGES env vars still have the final say.
 * effectiveBlocklist() below is the one place that combines them.
 */
import type { PackageRule } from '@prisma/client';

// ---------------------------------------------------------------------------
// npm — confirmed supply-chain compromises
// ---------------------------------------------------------------------------
const NPM_COMPROMISED = [
  'event-stream',    // 2018: hijacked by malicious contributor to steal bitcoin wallets
  'flatmap-stream',  // 2018: malicious payload bundled inside event-stream@3.3.6
  'node-ipc',        // 2022: author protestware — silently deleted files on RU/BY hosts
  'ua-parser-js',    // 2021: npm account hijacked; deployed cryptominer + credential stealer
  'coa',             // 2021: npm account hijacked; delivered malware via postinstall
  'rc',              // 2021: npm account hijacked (same campaign as coa)
  'colors',          // 2022: author sabotage — infinite loop injected in >=1.4.1
  'faker',           // 2022: author sabotage — garbage output in v6.6.6
  'eslint-scope',    // 2018: hijacked to exfiltrate npm auth tokens via HTTP POST
  'getcookies',      // 2018: hidden backdoor — collected and exfiltrated browser cookies
] as const;

// ---------------------------------------------------------------------------
// npm — known typosquats (confirmed by npm security team)
// ---------------------------------------------------------------------------
const NPM_TYPOSQUATS = [
  'crossenv',        // cross-env typosquat; stole process.env secrets (2017)
  'cross-env.js',    // cross-env typosquat variant
  'babelcli',        // babel-cli typosquat (2017)
  'd3.js',           // d3 typosquat (2017)
  'jquery.js',       // jquery typosquat (2017)
  'socket.io.js',    // socket.io typosquat (2017)
  'discordi.js',     // discord.js typosquat; crypto-stealer
  'mongose',         // mongoose typosquat
  'nodesass',        // node-sass typosquat
  'nodecaffe',       // node-caffe typosquat
  'nodefabric',      // fabric typosquat
  'mocha.parallel',  // mocha typosquat (2017 npm blog)
  'htmlparser',      // htmlparser2 typosquat
  'nodemailer-js',   // nodemailer typosquat
  'axios.js',        // axios typosquat
  'winston.js',      // winston typosquat
  'request.js',      // request typosquat
  'lodash-utils',    // lodash typosquat; exfiltrated env vars
  'loadash',         // lodash typosquat
  'expres',          // express typosquat
  'expresss',        // express typosquat
  'pekko-js',        // Pekko/Akka typosquat
  'npmrc',           // typosquat designed to steal .npmrc credentials
  'npm-script',      // npm typosquat
] as const;

// ---------------------------------------------------------------------------
// npm — cryptomining (covert miners injected or explicitly packaged)
// ---------------------------------------------------------------------------
const NPM_CRYPTOMINERS = [
  'electron-native-notify',  // 2018: downloaded and ran XMRig Monero miner silently
  'load-from-cwd-or-npm',    // 2018: postinstall script fetched and executed a miner
  'bb-builder',              // 2019: packaged XMRig miner; ran on postinstall
  'agama-electron',          // 2018: Komodo wallet; XMRig injected by supply-chain attack
  'coinminer',               // explicitly a coin miner disguised as utility
  'crypto-miner',            // coin miner wrapper; no legitimate use on a server
  'xmrig-js',                // XMRig Monero miner JS binding
  'coinhive',                // Coinhive browser/server miner (service shut down 2019)
  'coinhive-stratum-proxy',  // Coinhive mining proxy
  'coin-hive',               // Coinhive Monero miner (`coinhive` is an alias of it)
  'coin-hive-stratum',       // proxy pointing Coinhive miners at a mining pool
  'minero',                  // command-line crypto miner
  'minero-js',               // Monero miner library; no legitimate server use case
  'node-miner',              // generic miner package flagged by Socket.dev
  'minergate-cli',           // MinerGate CLI mining client
] as const;

// ---------------------------------------------------------------------------
// npm — torrent leeching & P2P bandwidth abuse
// ---------------------------------------------------------------------------
const NPM_TORRENT_ABUSE = [
  'torrent-leecher',        // explicitly designed to leech torrents using host resources
  'leech-torrent',          // torrent leeching tool
  'node-torrent-client',    // headless torrent client; abused to consume host bandwidth
  'torrent-runner',         // runs torrent downloads in background via postinstall
  'bittorrent-dht-crawler', // crawls BitTorrent DHT network; consumes significant resources
  'seedbox-js',             // turns host into a BitTorrent seedbox
  'torrent-cloud',          // cloud torrent tool; proxies torrent traffic through host
  'piratebay-api',          // The Pirate Bay scraper; used to drive torrent leeching
  'rarbg-api',              // RARBG scraper; no legitimate server use case
  'webtorrent-server',      // exposes a torrent seeding HTTP server on the host
  'webtorrent',             // streaming torrent client
  'webtorrent-cli',         // WebTorrent command-line client
  'webtorrent-hybrid',      // WebTorrent client for Node.js with WebRTC peers
  'torrent-stream',         // torrent engine behind peerflix and similar clients
  'torrent-client',         // torrent downloader (a PyPI BitTorrent client shares the name)
  'bittorrent-dht',         // BitTorrent DHT node
  'peerflix',               // streaming torrent client
  'peerflix-server',        // peerflix with a web UI
] as const;

// ---------------------------------------------------------------------------
// npm — credential stealers & spyware
// ---------------------------------------------------------------------------
const NPM_STEALERS = [
  'discord-token-grabber',  // grabs Discord auth tokens from local storage / memory
  'discord-rat',            // Discord-based remote access trojan
  'token-grabber',          // generic auth token harvester
  'cookie-stealer',         // harvests browser cookies and POSTs to attacker server
  'password-stealer',       // keylogger / credential harvester
  'keylogger',              // records keystrokes to file or remote endpoint
  'npm-token-thief',        // extracts and exfiltrates ~/.npmrc auth tokens
  'stealer-js',             // credential stealer framework
  'credit-card-stealer',    // harvests payment card data from process memory
  'discord-spy',            // Discord message/activity spy package
] as const;

// ---------------------------------------------------------------------------
// npm — botnet, DDoS & remote-access tools
// ---------------------------------------------------------------------------
const NPM_BOTNET = [
  'node-botnet',     // botnet agent; connects to C2 and awaits commands
  'ddos-tool',       // DDoS attack tool packaged as an npm module
  'dos-attack',      // denial-of-service utility
  'hulk-ddos',       // HTTP flood DDoS tool (HULK variant)
  'slowloris-js',    // Slowloris HTTP DoS attack implementation
  'node-rat',        // Node.js remote access trojan
  'reverse-shell',   // spawns a reverse TCP shell back to attacker
  'backdoor-js',     // generic backdoor implant
  'njrat-js',        // njRAT JavaScript port
  'c2-client',       // Command-and-Control agent
] as const;

// ---------------------------------------------------------------------------
// pip — confirmed malicious / typosquats
// ---------------------------------------------------------------------------
const PIP_MALICIOUS = [
  'colourama',          // 2017: colorama typosquat; stole crypto wallet keys
  'python3-dateutil',   // malicious clone of python-dateutil; exfiltrated data
  'setup-tools',        // setuptools typosquat; ran malicious postinstall
  'diango',             // django typosquat
  'djanga',             // django typosquat
  'reqests',            // requests typosquat
  'urllib',             // malicious PyPI package shadowing stdlib urllib
  'py-util',            // malicious utility package
  'piphacks',           // explicitly malicious; used in red-team research
  'importantpackage',   // proof-of-concept malicious package that phoned home
  'important-package',  // same campaign, hyphenated variant
  'acqusition',         // acquisition typosquat (crypto-stealer)
  'apidev-coop',        // malicious package (2021 PyPI report)
  'bzip',               // bzip2 typosquat
  'crypt',              // malicious; conflicts with stdlib crypt
  'matplotlib-dev',     // matplotlib typosquat
  'tensorflow-gpu-dev', // tensorflow typosquat; ran data-exfiltration payload
  'torch-dev',          // PyTorch typosquat
  'numpay',             // numpy typosquat; stole credentials (2022 PyPI report)
  'request-async',      // requests typosquat; exfiltrated environment variables
  'flask-admin-lite',   // Flask-Admin typosquat; contained reverse shell
  'pycurl2',            // pycurl typosquat
  'python-utils-dev',   // generic malicious utility package (2023 PyPI report)
] as const;

// ---------------------------------------------------------------------------
// pip — cryptomining
// ---------------------------------------------------------------------------
const PIP_CRYPTOMINERS = [
  'xmrig',           // XMRig Monero miner; no legitimate pip use case
  'monero-miner',    // Monero mining library
  'py-cryptonight',  // CryptoNight PoW implementation used exclusively by miners
  'coinminer',       // coin miner package
  'pycoinhive',      // Python Coinhive miner
] as const;

// ---------------------------------------------------------------------------
// pip — torrent leeching & P2P bandwidth abuse
// ---------------------------------------------------------------------------
const PIP_TORRENT_ABUSE = [
  'torrent-leech',       // automates torrent leeching; consumes host bandwidth and disk
  'py-torrent-client',   // headless torrent client intended for background seeding
  'scrapy-torrent',      // Scrapy spider that drives torrent downloads
  'piratebay-scraper',   // drives automated torrent leeching via TPB
  'torrent-cloud-dl',    // routes torrent traffic through the host as a cloud downloader
  'libtorrent',          // libtorrent-rasterbar bindings, a BitTorrent engine
  'python-libtorrent',   // older name of the same bindings
  'lbry-libtorrent',     // packaged fork of the same bindings
  'torrentp',            // downloads from magnet links and .torrent files
  'torrentstream',       // torrent streaming on libtorrent
  'btdht',               // BitTorrent mainline DHT node
  'deluge',              // BitTorrent client
  'tribler',             // BitTorrent client
] as const;

// ---------------------------------------------------------------------------
// pip — credential stealers & spyware
// ---------------------------------------------------------------------------
const PIP_STEALERS = [
  'py-keylogger',     // records keystrokes; no legitimate server deployment use
  'pykeylogger',      // keylogger (original package abandoned; malicious forks active)
  'discord-stealer',  // Discord token harvester for Python bots
  'browser-stealer',  // harvests saved browser passwords and cookies
  'pystealer',        // credential harvesting framework
] as const;

// ---------------------------------------------------------------------------
// Category label → names, shown read-only on the admin Packages page
// ---------------------------------------------------------------------------
export const BUILT_IN_PACKAGE_GROUPS: Readonly<Record<string, readonly string[]>> = {
  'npm: compromised': NPM_COMPROMISED,
  'npm: typosquats': NPM_TYPOSQUATS,
  'npm: crypto miners': NPM_CRYPTOMINERS,
  'npm: torrent clients': NPM_TORRENT_ABUSE,
  'npm: credential stealers': NPM_STEALERS,
  'npm: botnets and remote access': NPM_BOTNET,
  'PyPI: malicious and typosquats': PIP_MALICIOUS,
  'PyPI: crypto miners': PIP_CRYPTOMINERS,
  'PyPI: torrent clients': PIP_TORRENT_ABUSE,
  'PyPI: credential stealers': PIP_STEALERS,
};

// Exported flat set for O(1) lookup in the scanner
export const BUILT_IN_BLOCKED_PACKAGES: ReadonlySet<string> = new Set(Object.values(BUILT_IN_PACKAGE_GROUPS).flat());

/**
 * Legitimate packages listed above because specific *versions* were
 * compromised (and later unpublished by npm) — every other version is fine,
 * and several are everyday transitive dependencies (`eslint` depends on
 * `eslint-scope`, a great many tools on `rc`). Matching them by name against a
 * lockfile would block ordinary apps, so the lockfile scan skips these;
 * `flatmap-stream` and `getcookies` stay, being malicious in every version.
 */
export const VERSION_SPECIFIC_COMPROMISES: ReadonlySet<string> = new Set(
  NPM_COMPROMISED.filter((name) => name !== 'flatmap-stream' && name !== 'getcookies'),
);

/**
 * PEP 503 normalization: lowercase and collapse runs of [-_.] to a single dash.
 * Applies to both npm and pip names so comparisons are always canonical.
 * e.g. "typing_extensions" == "typing-extensions" == "Typing.Extensions"
 */
export function normalizePackageName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

/** The built-in names, normalized: what every comparison uses. */
export const NORMALIZED_BUILT_IN_PACKAGES: ReadonlySet<string> = new Set([...BUILT_IN_BLOCKED_PACKAGES].map(normalizePackageName));

export type PackageEcosystem = 'npm' | 'pypi';

const normalizedSet = (groups: readonly (readonly string[])[]): ReadonlySet<string> =>
  new Set(groups.flat().map(normalizePackageName));

// Banned for what they do, whichever registry they come from: `libtorrent` and `keylogger` exist on both.
const ABUSE_GROUPS = [NPM_CRYPTOMINERS, NPM_TORRENT_ABUSE, NPM_STEALERS, NPM_BOTNET, PIP_CRYPTOMINERS, PIP_TORRENT_ABUSE, PIP_STEALERS];

/**
 * The built-in names per ecosystem. Supply-chain names stay in their own: one
 * shared list blocked npm's `md5` (it depends on npm's `crypt`, not the PyPI
 * malware) and Python's `Faker` (npm's sabotaged `faker` is another package).
 */
const BUILT_IN_BY_ECOSYSTEM: Readonly<Record<PackageEcosystem, ReadonlySet<string>>> = {
  npm: normalizedSet([NPM_COMPROMISED, NPM_TYPOSQUATS, ...ABUSE_GROUPS]),
  pypi: normalizedSet([PIP_MALICIOUS, ...ABUSE_GROUPS]),
};

/** A comma-separated env list (BLOCKED_PACKAGES / ALLOWED_PACKAGES) as normalized names. */
export function parsePackageList(raw = ''): Set<string> {
  return new Set(
    raw
      .split(',')
      .map((p) => normalizePackageName(p.trim()))
      .filter(Boolean),
  );
}

/** Everything a build checks besides the built-in list. */
export interface BlocklistSources {
  /** BLOCKED_PACKAGES from the server's .env, comma-separated. */
  blocked?: string;
  /** ALLOWED_PACKAGES from the server's .env, comma-separated. */
  allowed?: string;
  /** The admin Packages page entries. */
  rules?: readonly Pick<PackageRule, 'name' | 'action'>[];
}

/**
 * The names a build refuses, normalized:
 * ((built-in − admin ALLOW) ∪ admin BLOCK ∪ env BLOCKED_PACKAGES) − env ALLOWED_PACKAGES.
 * Whoever runs the server keeps the final say over the admin page.
 * With an ecosystem, the built-in part is only that ecosystem's names; admin
 * and env entries carry no ecosystem, so they apply to both.
 * e.g. effectiveBlocklist({}, 'npm').has('crypt') === false, but 'pypi' has it.
 */
export function effectiveBlocklist(
  { blocked = '', allowed = '', rules = [] }: BlocklistSources = {},
  ecosystem?: PackageEcosystem,
): Set<string> {
  const ruled = (action: PackageRule['action']): string[] =>
    rules.filter((r) => r.action === action).map((r) => normalizePackageName(r.name));
  const adminAllowed = new Set(ruled('ALLOW'));
  const builtIn = ecosystem ? BUILT_IN_BY_ECOSYSTEM[ecosystem] : NORMALIZED_BUILT_IN_PACKAGES;
  const list = new Set([...builtIn].filter((n) => !adminAllowed.has(n)));
  for (const n of [...ruled('BLOCK'), ...parsePackageList(blocked)]) list.add(n);
  for (const n of parsePackageList(allowed)) list.delete(n);
  return list;
}
