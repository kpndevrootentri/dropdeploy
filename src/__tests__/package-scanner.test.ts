import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { scanPackages } from '@/services/deployment/package-scanner';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function makeTmpDir(): Promise<string> {
  return fs.promises.mkdtemp(path.join(os.tmpdir(), 'pkg-scan-test-'));
}

async function writeFile(dir: string, name: string, content: string): Promise<void> {
  await fs.promises.writeFile(path.join(dir, name), content, 'utf-8');
}

async function cleanup(dir: string): Promise<void> {
  await fs.promises.rm(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// package.json (npm)
// ---------------------------------------------------------------------------

describe('scanPackages — package.json', () => {
  let dir: string;
  beforeEach(async () => { dir = await makeTmpDir(); });
  afterEach(async () => { await cleanup(dir); });

  it('returns empty when no manifest files exist', async () => {
    const result = await scanPackages(dir);
    expect(result.blocked).toHaveLength(0);
  });

  it('detects a blocked package in dependencies', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({
      dependencies: { 'event-stream': '^3.3.6', 'express': '^4.0.0' },
    }));
    const { blocked } = await scanPackages(dir);
    expect(blocked).toContain('event-stream');
    expect(blocked).not.toContain('express');
  });

  it('detects a blocked package in devDependencies', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({
      devDependencies: { 'eslint-scope': '^3.7.1' },
    }));
    const { blocked } = await scanPackages(dir);
    expect(blocked).toContain('eslint-scope');
  });

  it('detects a blocked package in peerDependencies', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({
      peerDependencies: { 'node-ipc': '^9.2.1' },
    }));
    const { blocked } = await scanPackages(dir);
    expect(blocked).toContain('node-ipc');
  });

  it('detects a blocked package in optionalDependencies', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({
      optionalDependencies: { 'ua-parser-js': '^0.7.28' },
    }));
    const { blocked } = await scanPackages(dir);
    expect(blocked).toContain('ua-parser-js');
  });

  it('detects multiple blocked packages across dep fields', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({
      dependencies: { 'colors': '^1.4.0', 'lodash': '^4.0.0' },
      devDependencies: { 'faker': '^5.5.3' },
    }));
    const { blocked } = await scanPackages(dir);
    expect(blocked).toContain('colors');
    expect(blocked).toContain('faker');
    expect(blocked).not.toContain('lodash');
  });

  it('is case-insensitive for npm package names', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({
      dependencies: { 'Event-Stream': '^3.3.6' },
    }));
    const { blocked } = await scanPackages(dir);
    expect(blocked).toContain('Event-Stream');
  });

  it('passes a clean project with no blocked packages', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({
      dependencies: { 'react': '^18.0.0', 'typescript': '^5.0.0' },
    }));
    const { blocked } = await scanPackages(dir);
    expect(blocked).toHaveLength(0);
  });

  it('skips gracefully when package.json is not valid JSON', async () => {
    await writeFile(dir, 'package.json', '{ invalid json }');
    const result = await scanPackages(dir);
    expect(result.blocked).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// requirements.txt (pip)
// ---------------------------------------------------------------------------

describe('scanPackages — requirements.txt', () => {
  let dir: string;
  beforeEach(async () => { dir = await makeTmpDir(); });
  afterEach(async () => { await cleanup(dir); });

  it('detects a blocked pip package', async () => {
    await writeFile(dir, 'requirements.txt', 'colourama==1.0.0\nrequests>=2.0\n');
    const { blocked } = await scanPackages(dir);
    expect(blocked).toContain('colourama');
    expect(blocked).not.toContain('requests');
  });

  it('normalizes underscore vs dash — an underscore blocklist entry catches the dash form', async () => {
    // Operator blocklist uses the underscore form; requirements.txt the dash form.
    await writeFile(dir, 'requirements.txt', 'evil-lib>=4.0\n');
    const { blocked } = await scanPackages(dir, { blocked: 'evil_lib' });
    expect(blocked).toContain('evil-lib');
  });

  it('normalizes underscore vs dash — both forms are caught', async () => {
    await writeFile(dir, 'requirements.txt', 'evil_lib>=4.0\n');
    const { blocked } = await scanPackages(dir, { blocked: 'evil-lib' });
    expect(blocked).toContain('evil_lib');
  });

  it('does not block typing_extensions, a legitimate and ubiquitous package', async () => {
    await writeFile(dir, 'requirements.txt', 'typing_extensions>=4.0\n');
    const { blocked } = await scanPackages(dir);
    expect(blocked).toEqual([]);
  });

  it('follows -r includes inside the repo', async () => {
    await fs.promises.mkdir(path.join(dir, 'requirements'));
    await writeFile(dir, 'requirements.txt', '-r requirements/base.txt\nrequests\n');
    await writeFile(dir, 'requirements/base.txt', 'colourama==1.0\n');
    const { blocked } = await scanPackages(dir);
    expect(blocked).toContain('colourama');
  });

  it('reads the name from a PEP 508 direct reference', async () => {
    await writeFile(dir, 'requirements.txt', 'colourama @ https://example.com/colourama-1.0.tar.gz\n');
    const { blocked } = await scanPackages(dir);
    expect(blocked).toContain('colourama');
  });

  it('ignores comment lines and blank lines', async () => {
    await writeFile(dir, 'requirements.txt', [
      '# this is a comment',
      '',
      'requests>=2.0',
    ].join('\n'));
    const { blocked } = await scanPackages(dir);
    expect(blocked).toHaveLength(0);
  });

  it('ignores -r / -i / --index-url flags lines', async () => {
    await writeFile(dir, 'requirements.txt', [
      '-r base.txt',
      '--index-url https://pypi.org/simple',
      'requests>=2.0',
    ].join('\n'));
    const { blocked } = await scanPackages(dir);
    expect(blocked).toHaveLength(0);
  });

  it('strips version specifiers correctly', async () => {
    await writeFile(dir, 'requirements.txt', [
      'colourama>=1.0,<2.0',
      'diango~=3.0',
      'reqests!=1.0',
    ].join('\n'));
    const { blocked } = await scanPackages(dir);
    expect(blocked).toContain('colourama');
    expect(blocked).toContain('diango');
    expect(blocked).toContain('reqests');
  });

  it('strips extras in brackets', async () => {
    // e.g. "colourama[security]>=1.0"
    await writeFile(dir, 'requirements.txt', 'colourama[security]>=1.0\n');
    const { blocked } = await scanPackages(dir);
    expect(blocked).toContain('colourama');
  });
});

// ---------------------------------------------------------------------------
// pyproject.toml
// ---------------------------------------------------------------------------

describe('scanPackages — pyproject.toml', () => {
  let dir: string;
  beforeEach(async () => { dir = await makeTmpDir(); });
  afterEach(async () => { await cleanup(dir); });

  it('detects a blocked package in PEP 621 [project] dependencies', async () => {
    await writeFile(dir, 'pyproject.toml', `
[project]
name = "myapp"
dependencies = [
  "colourama>=1.0",
  "requests>=2.0",
]
`);
    const { blocked } = await scanPackages(dir);
    expect(blocked).toContain('colourama');
    expect(blocked).not.toContain('requests');
  });

  it('detects a blocked package in [tool.poetry.dependencies]', async () => {
    await writeFile(dir, 'pyproject.toml', `
[tool.poetry.dependencies]
python = "^3.11"
diango = "^3.2"
requests = "^2.28"
`);
    const { blocked } = await scanPackages(dir);
    expect(blocked).toContain('diango');
    expect(blocked).not.toContain('requests');
    expect(blocked).not.toContain('python');
  });

  it('normalizes underscore vs dash in pyproject.toml', async () => {
    await writeFile(dir, 'pyproject.toml', `
[project]
dependencies = ["evil-lib>=4.0"]
`);
    const { blocked } = await scanPackages(dir, { blocked: 'evil_lib' });
    expect(blocked).toContain('evil-lib');
  });

  it('passes a clean pyproject.toml', async () => {
    await writeFile(dir, 'pyproject.toml', `
[project]
dependencies = ["fastapi>=0.100", "pydantic>=2.0"]
`);
    const { blocked } = await scanPackages(dir);
    expect(blocked).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Torrent clients and crypto miners (Acceptable Use Policy)
// ---------------------------------------------------------------------------

describe('scanPackages — torrent clients and crypto miners', () => {
  let dir: string;
  beforeEach(async () => { dir = await makeTmpDir(); });
  afterEach(async () => { await cleanup(dir); });

  it('refuses npm miners and torrent clients, and PyPI torrent clients', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({ dependencies: { webtorrent: '^2.0.0', minero: '^1.0.0' } }));
    await writeFile(dir, 'requirements.txt', 'libtorrent==2.0.9\n');
    const { blocked } = await scanPackages(dir);
    expect(blocked).toEqual(expect.arrayContaining(['webtorrent', 'minero', 'libtorrent']));
  });

  it('passes lookalikes that only read torrent metadata', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({ dependencies: { 'parse-torrent': '^11.0.0' } }));
    await writeFile(dir, 'requirements.txt', 'torrentool==1.2.0\n');
    const { blocked } = await scanPackages(dir);
    expect(blocked).toEqual([]);
  });
});

describe('scanPackages — each ecosystem has its own built-in names', () => {
  let dir: string;
  beforeEach(async () => { dir = await makeTmpDir(); });
  afterEach(async () => { await cleanup(dir); });

  it('passes npm md5 and urllib, which share names with PyPI malware', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({ dependencies: { md5: '^2.3.0', urllib: '^4.0.0' } }));
    await writeFile(dir, 'package-lock.json', JSON.stringify({
      lockfileVersion: 3,
      packages: { 'node_modules/md5': {}, 'node_modules/crypt': {}, 'node_modules/charenc': {}, 'node_modules/urllib': {} },
    }));
    expect((await scanPackages(dir)).blocked).toEqual([]);
  });

  it('still refuses the PyPI crypt and urllib in Python manifests', async () => {
    await writeFile(dir, 'requirements.txt', 'crypt==1.0\n');
    await writeFile(dir, 'pyproject.toml', '[project]\ndependencies = ["urllib"]\n');
    expect((await scanPackages(dir)).blocked.sort()).toEqual(['crypt', 'urllib']);
  });

  it('passes Python Faker but refuses npm faker', async () => {
    await writeFile(dir, 'requirements.txt', 'Faker==30.0.0\n');
    expect((await scanPackages(dir)).blocked).toEqual([]);
    await writeFile(dir, 'package.json', JSON.stringify({ dependencies: { faker: '6.6.6' } }));
    expect((await scanPackages(dir)).blocked).toEqual(['faker']);
  });

  it('refuses abuse tools, admin names and env names from either registry', async () => {
    const sources = { blocked: 'env-evil', rules: [{ name: 'admin-evil', action: 'BLOCK' as const }] };
    await writeFile(dir, 'requirements.txt', 'webtorrent\nkeylogger\nadmin_evil\nenv_evil\n'); // npm-listed names
    expect((await scanPackages(dir, sources)).blocked.sort()).toEqual(['admin_evil', 'env_evil', 'keylogger', 'webtorrent']);
    await fs.promises.rm(path.join(dir, 'requirements.txt'));
    await writeFile(dir, 'package.json', JSON.stringify({ dependencies: { libtorrent: '1.0.0', 'monero-miner': '1.0.0', 'admin-evil': '1.0.0' } })); // PyPI-listed
    expect((await scanPackages(dir, sources)).blocked.sort()).toEqual(['admin-evil', 'libtorrent', 'monero-miner']);
  });
});

// ---------------------------------------------------------------------------
// blocked (BLOCKED_PACKAGES env var)
// ---------------------------------------------------------------------------

describe('scanPackages — blocked (env list)', () => {
  let dir: string;
  beforeEach(async () => { dir = await makeTmpDir(); });
  afterEach(async () => { await cleanup(dir); });

  it('blocks a package from the extra list (npm)', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({
      dependencies: { 'my-internal-banned-pkg': '^1.0.0' },
    }));
    const { blocked } = await scanPackages(dir, { blocked: 'my-internal-banned-pkg' });
    expect(blocked).toContain('my-internal-banned-pkg');
  });

  it('blocks a package from the extra list (pip)', async () => {
    await writeFile(dir, 'requirements.txt', 'internal-evil-lib==2.0\n');
    const { blocked } = await scanPackages(dir, { blocked: 'internal-evil-lib' });
    expect(blocked).toContain('internal-evil-lib');
  });

  it('handles comma-separated extra blocklist with whitespace', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({
      dependencies: { 'pkg-a': '^1.0', 'pkg-b': '^2.0', 'pkg-c': '^3.0' },
    }));
    const { blocked } = await scanPackages(dir, { blocked: ' pkg-a , pkg-b ' });
    expect(blocked).toContain('pkg-a');
    expect(blocked).toContain('pkg-b');
    expect(blocked).not.toContain('pkg-c');
  });

  it('normalizes extra blocklist names (underscore == dash)', async () => {
    await writeFile(dir, 'requirements.txt', 'custom-bad-lib==1.0\n');
    const { blocked } = await scanPackages(dir, { blocked: 'custom_bad_lib' });
    expect(blocked).toContain('custom-bad-lib');
  });

  it('ignores empty extra blocklist', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({
      dependencies: { 'react': '^18.0.0' },
    }));
    const { blocked } = await scanPackages(dir, { blocked: '' });
    expect(blocked).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Mixed manifests
// ---------------------------------------------------------------------------

describe('scanPackages — mixed manifests', () => {
  let dir: string;
  beforeEach(async () => { dir = await makeTmpDir(); });
  afterEach(async () => { await cleanup(dir); });

  it('reports blocked packages from multiple manifest files at once', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({
      dependencies: { 'event-stream': '^3.3.6' },
    }));
    await writeFile(dir, 'requirements.txt', 'colourama==1.0\n');
    const { blocked } = await scanPackages(dir);
    expect(blocked).toContain('event-stream');
    expect(blocked).toContain('colourama');
  });

  it('returns no duplicates when same package appears in multiple fields', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({
      dependencies: { 'event-stream': '^3.3.6' },
      devDependencies: { 'event-stream': '^3.3.6' },
    }));
    const { blocked } = await scanPackages(dir);
    const count = blocked.filter((p) => p === 'event-stream').length;
    expect(count).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// npm aliases and lockfiles
// ---------------------------------------------------------------------------

describe('scanPackages — npm aliases and package-lock.json', () => {
  let dir: string;
  beforeEach(async () => { dir = await makeTmpDir(); });
  afterEach(async () => { await cleanup(dir); });

  it('checks the package an npm alias installs, not just the alias name', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({
      dependencies: { 'harmless-name': 'npm:evil-lib@1.0.0', '@scope/ok': 'npm:@scope/evil@2.0.0' },
    }));
    const { blocked } = await scanPackages(dir, { blocked: 'evil-lib,@scope/evil' });
    expect(blocked).toEqual(expect.arrayContaining(['evil-lib', '@scope/evil']));
  });

  it('finds a blocked transitive dependency in a v3 lockfile', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({ dependencies: { express: '^4.0.0' } }));
    await writeFile(dir, 'package-lock.json', JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { name: 'app' },
        'node_modules/express': {},
        'node_modules/express/node_modules/evil-lib': {},
      },
    }));
    const { blocked } = await scanPackages(dir, { blocked: 'evil-lib' });
    expect(blocked).toContain('evil-lib');
    expect(blocked).not.toContain('express');
  });

  it('finds a blocked package in a v1 lockfile', async () => {
    await writeFile(dir, 'package-lock.json', JSON.stringify({
      lockfileVersion: 1,
      dependencies: { a: { dependencies: { 'evil-lib': {} } } },
    }));
    const { blocked } = await scanPackages(dir, { blocked: 'evil-lib' });
    expect(blocked).toContain('evil-lib');
  });

  it('does not block everyday transitive deps whose bad versions were unpublished', async () => {
    // eslint depends on eslint-scope; many tools on rc. Only specific, long-gone
    // versions were malicious, so a lockfile containing them is normal.
    await writeFile(dir, 'package-lock.json', JSON.stringify({
      lockfileVersion: 3,
      packages: { 'node_modules/eslint-scope': {}, 'node_modules/rc': {}, 'node_modules/flatmap-stream': {} },
    }));
    const { blocked } = await scanPackages(dir);
    expect(blocked).toEqual(['flatmap-stream']);
  });

  it('lets the operator allowlist exempt a built-in entry', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({ dependencies: { colors: '^1.4.0', faker: '^5.5.3' } }));
    const { blocked } = await scanPackages(dir, { allowed: 'colors' });
    expect(blocked).toEqual(['faker']);
  });
});

// ---------------------------------------------------------------------------
// Admin Packages page entries
// ---------------------------------------------------------------------------

describe('scanPackages — admin entries', () => {
  let dir: string;
  beforeEach(async () => { dir = await makeTmpDir(); });
  afterEach(async () => { await cleanup(dir); });

  it('blocks an admin-added name in the manifest and in package-lock.json', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({ dependencies: { '@acme/evil': '^1.0.0' } }));
    await writeFile(dir, 'package-lock.json', JSON.stringify({
      lockfileVersion: 3,
      packages: { 'node_modules/@acme/evil': {}, 'node_modules/@acme/evil/node_modules/deep_evil': {} },
    }));
    const { blocked } = await scanPackages(dir, { rules: [{ name: '@acme/evil', action: 'BLOCK' }, { name: 'deep-evil', action: 'BLOCK' }] });
    expect(blocked.sort()).toEqual(['@acme/evil', 'deep_evil']);
  });

  it('lets an admin allow a built-in name, while the env lists keep the final say', async () => {
    await writeFile(dir, 'package.json', JSON.stringify({ dependencies: { colors: '^1.4.0', 'my-lib': '^1.0.0' } }));
    expect((await scanPackages(dir, { rules: [{ name: 'colors', action: 'ALLOW' }] })).blocked).toEqual([]);
    expect((await scanPackages(dir, { blocked: 'colors', rules: [{ name: 'colors', action: 'ALLOW' }] })).blocked).toEqual(['colors']);
    expect((await scanPackages(dir, { allowed: 'my-lib', rules: [{ name: 'my-lib', action: 'BLOCK' }] })).blocked).toEqual(['colors']);
  });

  it('still skips the version-specific built-in names in a lockfile', async () => {
    await writeFile(dir, 'package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/rc': {} } }));
    expect((await scanPackages(dir, { rules: [{ name: 'evil', action: 'BLOCK' }] })).blocked).toEqual([]);
  });
});
