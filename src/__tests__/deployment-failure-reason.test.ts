import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const WORK_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'failure-reason-'));
Object.assign(process.env, {
  DATABASE_URL: 'postgresql://x@localhost/x',
  JWT_SECRET: 'x'.repeat(32),
  ENV_ENCRYPTION_KEY: '0'.repeat(64),
  BASE_DOMAIN: 'app.test',
  NEXT_PUBLIC_BASE_DOMAIN: 'app.test',
  STATIC_SERVE_DIR: WORK_DIR,
  PROJECTS_DIR: '/srv/projects',
  BULLMQ_JOB_TIMEOUT_MS: String(15 * 60_000),
});

const mockPublish = jest.fn<Promise<number>, [string, string]>(async () => 1);
jest.mock('@/lib/redis', () => ({ getRedisConnection: () => ({ publish: (channel: string, message: string) => mockPublish(channel, message) }) }));
const mockGetToken = jest.fn<Promise<string | null>, [string, string]>(async () => null);
jest.mock('@/services/git-provider', () => ({ gitProviderService: { getTokenForDeployment: (userId: string, source: string) => mockGetToken(userId, source) } }));
jest.mock('@/lib/type-detector', () => ({ detectFromFiles: async () => null }));
const mockScan = jest.fn<Promise<{ blocked: string[] }>, unknown[]>(async () => ({ blocked: [] }));
jest.mock('@/services/deployment/package-scanner', () => ({ scanPackages: (...args: unknown[]) => mockScan(...args) }));
const mockPrisma = {
  $transaction: jest.fn(async (ops: unknown[]) => Promise.all(ops)),
  deployment: {
    updateMany: jest.fn(async () => ({ count: 1 })),
    findMany: jest.fn(async () => []),
    update: jest.fn(async (args: { data: Record<string, unknown> }) => args.data),
  },
  project: { findMany: jest.fn(async () => []), updateMany: jest.fn(async () => ({ count: 0 })), findUnique: jest.fn(async (): Promise<object | null> => null) },
};
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
// Deployment notifications are covered by notification-service.test.ts.
const mockFinished = jest.fn<Promise<void>, [string]>(async () => undefined);
const mockRecovered = jest.fn<Promise<void>, [object, object]>(async () => undefined);
jest.mock('@/services/notification', () => ({
  notificationService: { deploymentFinished: (id: string) => mockFinished(id), siteRecovered: (p: object, i: object) => mockRecovered(p, i) },
}));

// Required, not imported: the env above must be set before the services read their config.
/* eslint-disable @typescript-eslint/no-require-imports */
const { DeploymentService } = require('@/services/deployment/deployment.service');
const { failureReason } = require('@/services/deployment/failure-reason');
const { DeploymentRepository } = require('@/repositories/deployment.repository');
const { CohortRepository } = require('@/repositories/cohort.repository');
const { ProjectRepository } = require('@/repositories/project.repository');
const { UploadDeployService } = require('@/services/upload/upload.deploy.service');
const { DockerService, candidateContainerName } = require('@/services/docker/docker.service');
const { GitReconnectRequiredError } = require('@/lib/errors');
/* eslint-enable @typescript-eslint/no-require-imports */

afterAll(() => fs.rmSync(WORK_DIR, { recursive: true, force: true }));

describe('failureReason', () => {
  it('picks the first line of the output that reads like an error, skipping warnings and headings', () => {
    const message = [
      "The command '/bin/sh -c npm run build' returned a non-zero code: 1",
      '',
      'Build output (last 20 lines):',
      '[10:00:00.000] npm warn deprecated inflight@1.0.6: not supported',
      '[10:00:00.001] npm error Lifecycle script `build` failed with error:',
      '[10:00:00.002] npm error Missing script: "build"',
      '[10:00:00.003] npm error A complete log of this run can be found in: /root/.npm/_logs/x.log',
    ].join('\n');
    expect(failureReason(message)).toBe('npm error Missing script: "build"');
  });

  it("drops the colour codes Docker puts on a build's stderr", () => {
    expect(failureReason("The command returned a non-zero code: 1\n[10:00:00.000] \u001b[91msrc/app.ts(3,7): error TS2322: bad\u001b[0m")).toBe('src/app.ts(3,7): error TS2322: bad');
  });

  it('falls back to the summary line when the output has no error line', () => {
    expect(failureReason('The app did not start listening within 60s.\nServer ready\n')).toBe('The app did not start listening within 60s.');
  });

  it('never shows an env var value, even one printed by the app or split over lines', () => {
    const message = 'The app exited during startup (exit code 1).\nError: bad DATABASE_URL postgres://u:hunter22@db/x and key -----BEGIN-----abcdef';
    const reason = failureReason(message, ['postgres://u:hunter22@db/x', '-----BEGIN-----abcdef\nghijkl\n-----END-----']);
    expect(reason).toBe('Error: bad DATABASE_URL [REDACTED] and key [REDACTED]');
  });

  it('skips the heading lines npm and webpack builds print before the cause', () => {
    const tail = (...lines: string[]) => ["The command '/bin/sh -c npm ci' returned a non-zero code: 1", '', 'Build output (last 20 lines):', ...lines.map((l) => `[10:00:00.000] ${l}`)].join('\n');
    expect(failureReason(tail('npm error code ERESOLVE', 'npm error ERESOLVE could not resolve', 'npm error', 'npm error While resolving: app@0.1.0', 'npm error peer react@"^18.0.0" from some-lib@1.0.0')))
      .toBe('npm error ERESOLVE could not resolve');
    expect(failureReason(tail('npm error code E404', 'npm error 404 Not Found - GET https://registry.npmjs.org/reactt - Not found', 'npm error 404')))
      .toBe('npm error 404 Not Found - GET https://registry.npmjs.org/reactt - Not found');
    expect(failureReason(tail('Failed to compile.', '', './src/app/page.tsx', "Module not found: Can't resolve '@/components/Foo'", '> Build failed because of webpack errors')))
      .toBe("Module not found: Can't resolve '@/components/Foo'");
  });

  it("skips npm ci's refusal of a repo with no lockfile, for the npm install error after it", () => {
    // Abridged from a real build of a repo with a misspelled dependency and no package-lock.json.
    const message = "The command '/bin/sh -c ... (npm ci || npm install); fi' returned a non-zero code: 1\n\nBuild output (last 20 lines):\n" +
      '[03:22:10.040]  ---> Running in edb652b9f961\n' +
      '[03:22:10.261] \u001b[91mnpm error code EUSAGE\n\u001b[0m[03:22:10.262] \u001b[91mnpm error\n' +
      'npm error The `npm ci` command can only install with an existing package-lock.json or\nnpm error Usage:\nnpm error npm ci\n' +
      'npm error Run "npm help ci" for more info\n\u001b[0m[03:22:10.262] \u001b[91mnpm error A complete log of this run can be found in: /home/node/.npm/_logs/a.log\n' +
      '\u001b[0m[03:22:10.818] \u001b[91mnpm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/reactt-no-such-pkg - Not found\n' +
      "\u001b[0m[03:22:10.818] \u001b[91mnpm error 404\nnpm error 404  'reactt-no-such-pkg@^1.0.0' is not in this registry.\n";
    expect(failureReason(message)).toBe('npm error 404 Not Found - GET https://registry.npmjs.org/reactt-no-such-pkg - Not found');
  });

  it("cuts the server's own directories out of paths", () => {
    expect(failureReason(`ENOSPC: no space left on device, open '${WORK_DIR}/shop.next-abc/index.html'`)).toBe("ENOSPC: no space left on device, open 'shop.next-abc/index.html'");
    expect(failureReason(`ENOENT: no such file or directory, rename '${WORK_DIR}/shop.next-abc' -> '${WORK_DIR}/shop'`)).toBe("ENOENT: no such file or directory, rename 'shop.next-abc' -> 'shop'");
    expect(failureReason("fatal: destination path '/srv/projects/shop' already exists and is not an empty directory.")).toBe("fatal: destination path 'shop' already exists and is not an empty directory.");
    expect(failureReason("EACCES: permission denied, mkdir '/srv/projects'")).toBe("EACCES: permission denied, mkdir '…'");
  });

  it('cuts the directories before redacting, so an env value that is part of one cannot keep the path', () => {
    expect(failureReason("EACCES: permission denied, mkdir '/srv/projects/shop'", ['projects'])).toBe("EACCES: permission denied, mkdir 'shop'");
  });

  it('caps the length after redacting, so no part of a value survives the cut', () => {
    const secret = 's'.repeat(400);
    const reason = failureReason(`Error: ${'x'.repeat(280)}${secret}`, [secret]);
    expect(reason.length).toBeLessThanOrEqual(300);
    expect(reason).not.toContain('sss');
    expect(failureReason(`Error: ${'y'.repeat(500)}`)).toHaveLength(300);
  });
});

/** A deployment that goes through buildAndDeploy, with Docker and git stubbed out. */
function setup(over: { project?: Record<string, unknown>; rollbackOfId?: string } = {}) {
  const row: Record<string, unknown> = {
    id: 'dep-1', projectId: 'p1', status: 'QUEUED', buildStep: null, rollbackOfId: over.rollbackOfId ?? null, createdAt: new Date('2026-11-30T10:00:00Z'),
  };
  const project = {
    id: 'p1', slug: 'shop', type: 'NODEJS', useStaticHosting: false, githubUrl: 'https://github.com/o/shop',
    branch: 'main', source: 'GITHUB', userId: 'u1', ...over.project,
  };
  const deploymentRepo = {
    findByIdWithProject: jest.fn(async () => ({ ...row, project })),
    findById: jest.fn(async () => null),
    update: jest.fn(async (_id: string, data: Record<string, unknown>) => Object.assign(row, data)),
    saveBuildLog: jest.fn<Promise<void>, [string, string]>(async () => undefined),
    claimForBuild: jest.fn(async () => {
      if (row.status !== 'QUEUED' && row.status !== 'FAILED') return false; // as the real one's where clause
      Object.assign(row, { status: 'BUILDING', buildStep: null, failureReason: null, buildLog: null, completedAt: null, startedAt: new Date() });
      return true;
    }),
    markFailed: jest.fn(async (_id: string, data: Record<string, unknown>) => {
      if (row.status === 'DEPLOYED') return false; // as the real one's where clause
      Object.assign(row, data, { status: 'FAILED' });
      return true;
    }),
    activate: jest.fn(async () => row),
    findActiveContainerPorts: jest.fn(async () => []),
    findWithRetainedImages: jest.fn(async () => []),
  };
  const docker = {
    buildImage: jest.fn(async () => 'dropdeploy/shop:latest'),
    imageSize: jest.fn(async () => 100 * 1024 * 1024),
    tagForDeployment: jest.fn(async () => 'dropdeploy/shop:d-dep-1'),
    extractStaticFiles: jest.fn(async () => undefined),
    startContainer: jest.fn(async () => 4000),
    waitUntilReady: jest.fn(async () => undefined),
    promoteContainer: jest.fn(async () => undefined),
    retireLiveContainer: jest.fn(async () => undefined),
    stopAndRemoveContainer: jest.fn(async () => undefined),
    removeSupersededImages: jest.fn(async () => undefined),
    removeImage: jest.fn(async () => undefined),
  };
  const git = { getWorkDir: jest.fn(() => WORK_DIR), ensureRepo: jest.fn(async () => ({ workDir: WORK_DIR, commitHash: 'abc1234' })) };
  const envVar = { resolveForDeployment: jest.fn(async () => ({ API_KEY: 'sk-live-123456' })) };
  const packageRules = { findAll: jest.fn(async (): Promise<unknown[]> => []) };
  const service = new DeploymentService(deploymentRepo as never, { findStopState: async () => null } as never, {} as never, docker as never, git as never, envVar as never, undefined, packageRules);
  return { service, row, docker, git, deploymentRepo, packageRules };
}

describe('each way a deployment fails records where and why', () => {
  beforeEach(() => {
    mockScan.mockResolvedValue({ blocked: [] });
    mockGetToken.mockReset().mockResolvedValue(null);
  });

  const RECONNECT_IN_SETTINGS = 'Your GitHub connection has expired or was revoked. Reconnect GitHub in account Settings → Git Connections to continue.';

  it('clone: refused credentials without a stored token point to connecting the account', async () => {
    const { service, row, git } = setup();
    git.ensureRepo.mockRejectedValueOnce(new Error("fatal: could not read Username for 'https://github.com': terminal prompts disabled"));
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow();
    expect(row).toMatchObject({
      status: 'FAILED',
      buildStep: 'CLONING',
      failureReason: 'Git authentication failed for GitHub. If the repository is private, connect GitHub in account Settings → Git Connections.',
    });
  });

  it.each([
    ['Authentication failed', 'remote: Invalid username or password.\nfatal: Authentication failed for \'https://github.com/o/shop/\''],
    ['a 401', "fatal: unable to access 'https://github.com/o/shop/': The requested URL returned error: 401"],
  ])('clone: a stored token refused with %s fails with the reconnect sentence and never the token', async (_name, stderr) => {
    const token = 'gho_fake_secret_token';
    mockGetToken.mockResolvedValue(token);
    const { service, row, git } = setup();
    git.ensureRepo.mockRejectedValueOnce(new Error(stderr));
    const thrown = await service.buildAndDeploy('dep-1').catch((err: Error) => err);
    expect(git.ensureRepo).toHaveBeenCalledWith('https://github.com/o/shop', 'shop', 'main', { username: 'x-access-token', token }, expect.anything());
    expect(row).toMatchObject({ status: 'FAILED', buildStep: 'CLONING', failureReason: RECONNECT_IN_SETTINGS });
    expect(thrown).toBeInstanceOf(GitReconnectRequiredError);
    expect(JSON.stringify([row, thrown.message])).not.toContain(token);
  });

  it.each([
    ['a missing repository', "remote: Repository not found.\nfatal: repository 'https://github.com/o/shop/' not found"],
    ['a 403', "fatal: unable to access 'https://github.com/o/shop/': The requested URL returned error: 403"],
  ])('clone: with a stored token, %s says the connected account cannot read the repository', async (_name, stderr) => {
    mockGetToken.mockResolvedValue('gho_fake_secret_token');
    const { service, row, git } = setup();
    git.ensureRepo.mockRejectedValueOnce(new Error(stderr));
    await expect(service.buildAndDeploy('dep-1')).rejects.not.toBeInstanceOf(GitReconnectRequiredError);
    expect(row.failureReason).toBe(
      'The repository was not found, or your connected GitHub account cannot read it. If it belongs to an organization, an owner may need to approve the app.',
    );
  });

  it('clone: with a stored token, a network failure is not blamed on the token', async () => {
    mockGetToken.mockResolvedValue('gho_fake_secret_token');
    const offline = setup();
    offline.git.ensureRepo.mockRejectedValueOnce(new Error("fatal: unable to access 'https://github.com/o/shop/': Could not resolve host: github.com"));
    await expect(offline.service.buildAndDeploy('dep-1')).rejects.toThrow();
    expect(offline.row.failureReason).toBe("fatal: unable to access 'https://github.com/o/shop/': Could not resolve host: github.com");
  });

  it('clone: a GitLab connection removed by a rejected refresh (no token) points to connecting GitLab', async () => {
    const { service, row, git } = setup({ project: { source: 'GITLAB', githubUrl: 'https://gitlab.com/o/shop' } });
    git.ensureRepo.mockRejectedValueOnce(new Error("fatal: could not read Username for 'https://gitlab.com': terminal prompts disabled"));
    await expect(service.buildAndDeploy('dep-1')).rejects.not.toBeInstanceOf(GitReconnectRequiredError);
    expect(row).toMatchObject({
      status: 'FAILED',
      buildStep: 'CLONING',
      failureReason: 'Git authentication failed for GitLab. If the repository is private, connect GitLab in account Settings → Git Connections.',
    });
  });

  it("clone: with a stored token, GitLab's hidden project says the connected account cannot read it", async () => {
    mockGetToken.mockResolvedValue('glpat-fake');
    const { service, row, git } = setup({ project: { source: 'GITLAB', githubUrl: 'https://gitlab.com/g/p' } });
    git.ensureRepo.mockRejectedValueOnce(new Error(
      "remote: The project you were looking for could not be found or you don't have permission to view it.\nfatal: repository 'https://gitlab.com/g/p.git/' not found",
    ));
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow();
    expect(row.failureReason).toBe(
      'The repository was not found, or your connected GitLab account cannot read it. If it belongs to an organization, an owner may need to approve the app.',
    );
  });

  it('clone: a branch that does not exist, without the server path git prints first', async () => {
    const { service, row, git } = setup();
    git.ensureRepo.mockRejectedValueOnce(new Error("Cloning into '/srv/projects/shop'...\nwarning: Could not find remote branch dev to clone.\nfatal: Remote branch dev not found in upstream origin\n"));
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow();
    expect(row).toMatchObject({ buildStep: 'CLONING', failureReason: 'fatal: Remote branch dev not found in upstream origin' });
  });

  it("clone: a network failure keeps git's own line; only a 401 or 403 is blamed on the token", async () => {
    const offline = setup();
    offline.git.ensureRepo.mockRejectedValueOnce(new Error("Cloning into '/srv/projects/shop'...\nfatal: unable to access 'https://github.com/o/shop/': Could not resolve host: github.com\n"));
    await expect(offline.service.buildAndDeploy('dep-1')).rejects.toThrow();
    expect(offline.row).toMatchObject({ buildStep: 'CLONING', failureReason: "fatal: unable to access 'https://github.com/o/shop/': Could not resolve host: github.com" });

    const forbidden = setup();
    forbidden.git.ensureRepo.mockRejectedValueOnce(new Error("fatal: unable to access 'https://github.com/o/shop/': The requested URL returned error: 403"));
    await expect(forbidden.service.buildAndDeploy('dep-1')).rejects.toThrow();
    expect(forbidden.row.failureReason).toMatch(/^Git authentication failed for GitHub\./);
  });

  it('package scan: a blocked package', async () => {
    mockScan.mockResolvedValueOnce({ blocked: ['event-stream'] });
    const { service, row } = setup();
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow();
    expect(row).toMatchObject({ buildStep: 'SCANNING', failureReason: 'Blocked package(s) detected: event-stream' });
  });

  it('package scan: reads the admin Packages entries once and passes them with the env lists', async () => {
    const { service, packageRules } = setup();
    const rules = [{ name: 'my-evil-lib', action: 'BLOCK' }];
    packageRules.findAll.mockResolvedValueOnce(rules);
    await service.buildAndDeploy('dep-1').catch(() => undefined);
    expect(packageRules.findAll).toHaveBeenCalledTimes(1);
    expect(mockScan).toHaveBeenCalledWith(WORK_DIR, { blocked: undefined, allowed: undefined, rules });
  });

  it('package scan: a failed read of the admin entries fails the build instead of scanning without them', async () => {
    const { service, row, packageRules } = setup();
    mockScan.mockClear();
    packageRules.findAll.mockRejectedValueOnce(Object.assign(new Error("Can't reach database server"), { code: 'P1001' }));
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow();
    expect(row).toMatchObject({ status: 'FAILED', buildStep: 'SCANNING' });
    expect(mockScan).not.toHaveBeenCalled();
  });

  it('package scan: a package_rules table not created yet (before db:push) scans with the built-in and env lists only', async () => {
    const { service, row, packageRules, docker } = setup();
    mockScan.mockClear();
    packageRules.findAll.mockRejectedValueOnce(Object.assign(new Error('The table `public.package_rules` does not exist'), { code: 'P2021' }));
    await service.buildAndDeploy('dep-1').catch(() => undefined);
    expect(mockScan).toHaveBeenCalledWith(WORK_DIR, { blocked: undefined, allowed: undefined, rules: [] });
    expect(row.buildStep).not.toBe('SCANNING');
    expect(docker.buildImage).toHaveBeenCalled();
  });

  it('clone: a repository over the size limit, whose clone is then deleted', async () => {
    const { service, row, git, docker } = setup();
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'big-repo-'));
    fs.writeFileSync(path.join(repo, 'video.mp4'), '');
    fs.truncateSync(path.join(repo, 'video.mp4'), 301 * 1024 * 1024); // sparse: no real disk used
    git.ensureRepo.mockResolvedValueOnce({ workDir: repo, commitHash: 'abc1234' });
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow();
    expect(row).toMatchObject({ buildStep: 'CLONING', failureReason: expect.stringMatching(/^The repository is over 301 MB without \.git, past the 300 MB limit\. Keep large media/) });
    expect(fs.existsSync(repo)).toBe(false);
    expect(docker.buildImage).not.toHaveBeenCalled();
  });

  it('clone: a clone that grows past twice the size limit is stopped while it runs, and deleted', async () => {
    jest.useFakeTimers();
    try {
      const { service, row, git, docker } = setup();
      const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'growing-clone-'));
      git.getWorkDir.mockReturnValue(clone);
      git.ensureRepo.mockImplementationOnce((...args: unknown[]) => {
        const signal = args[4] as AbortSignal;
        fs.mkdirSync(path.join(clone, '.git'));
        fs.writeFileSync(path.join(clone, '.git', 'tmp_pack_x'), '');
        fs.truncateSync(path.join(clone, '.git', 'tmp_pack_x'), 601 * 1024 * 1024); // sparse: no real disk used
        jest.advanceTimersByTime(2_000);
        // Like simple-git: the git process is killed once the signal aborts.
        return new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error('Abort signal received'))));
      });
      await expect(service.buildAndDeploy('dep-1')).rejects.toThrow();
      expect(row).toMatchObject({ buildStep: 'CLONING', failureReason: expect.stringMatching(/^The repository is over 601 MB with \.git, past the 600 MB limit\. Keep large media/) });
      expect(fs.existsSync(clone)).toBe(false);
      expect(docker.buildImage).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('clone: a kept clone already past the limit is deleted and cloned afresh, not failed', async () => {
    const { service, git, docker } = setup();
    const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'bloated-clone-'));
    fs.mkdirSync(path.join(clone, '.git'));
    fs.writeFileSync(path.join(clone, '.git', 'pack-old'), '');
    fs.truncateSync(path.join(clone, '.git', 'pack-old'), 601 * 1024 * 1024); // sparse: no real disk used
    git.getWorkDir.mockReturnValue(clone);
    git.ensureRepo.mockImplementationOnce(async () => {
      expect(fs.existsSync(clone)).toBe(false);
      return { workDir: WORK_DIR, commitHash: 'abc1234' };
    });

    await service.buildAndDeploy('dep-1').catch(() => undefined);

    expect(git.ensureRepo).toHaveBeenCalledTimes(1);
    expect(docker.buildImage).toHaveBeenCalled();
  });

  it('build: the failing line of the build output, with env var values redacted', async () => {
    const { service, row, docker } = setup();
    docker.buildImage.mockRejectedValueOnce(new Error(
      "The command '/bin/sh -c npm run build' returned a non-zero code: 1\n\nBuild output (last 20 lines):\n" +
      '[10:00:00.000] Error: invalid key sk-live-123456\n',
    ));
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow();
    expect(row).toMatchObject({ buildStep: 'BUILDING_IMAGE', failureReason: 'Error: invalid key [REDACTED]' });
  });

  it('build: an image over the size limit is removed, and the live site is left alone', async () => {
    const { service, row, docker } = setup();
    docker.imageSize.mockResolvedValueOnce(3 * 1024 ** 3);
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow();
    expect(row).toMatchObject({
      buildStep: 'BUILDING_IMAGE',
      failureReason: 'The built image is 3072 MB, over the 2048 MB limit. If the app really needs a bigger image, ask an admin.',
    });
    expect(String(row.buildLog)).toContain('✗ The built image is 3072 MB');
    expect(docker.removeImage).toHaveBeenCalledWith('dropdeploy/shop:latest');
    expect(docker.tagForDeployment).not.toHaveBeenCalled();
    expect(docker.startContainer).not.toHaveBeenCalled();
    expect(docker.stopAndRemoveContainer).not.toHaveBeenCalled();
  });

  it('static export: extraction fails', async () => {
    const { service, row, docker } = setup({ project: { type: 'REACT', useStaticHosting: true } });
    docker.extractStaticFiles.mockRejectedValueOnce(new Error('No build output found at /app/dist'));
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow();
    expect(row).toMatchObject({ buildStep: 'EXTRACTING', failureReason: 'No build output found at /app/dist' });
  });

  it("start: the app crashes, with its own error line and no env var value (container output isn't scrubbed)", async () => {
    const { service, row, docker } = setup();
    docker.waitUntilReady.mockRejectedValueOnce(new Error(
      'The app exited during startup (exit code 1).\nlistening...\nError: key sk-live-123456 was rejected\n    at Module._resolveFilename',
    ));
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow();
    expect(row).toMatchObject({ buildStep: 'STARTING', failureReason: 'Error: key [REDACTED] was rejected' });
    expect(String(row.buildLog)).toContain('Error: key [REDACTED] was rejected');
    expect(String(row.buildLog)).not.toContain('sk-live-123456');
    expect(String(row.buildLog)).toContain('previous deployment is still live');
  });

  it('start: the app never listens', async () => {
    const { service, row, docker } = setup();
    docker.waitUntilReady.mockRejectedValueOnce(new Error('The app did not start listening within 60s.\n(no output)'));
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow();
    expect(row).toMatchObject({ buildStep: 'STARTING', failureReason: 'The app did not start listening within 60s.' });
    expect(docker.removeImage).toHaveBeenCalledWith('dropdeploy/shop:d-dep-1');
  });

  it('a run that fails after going live leaves the live row and its image alone', async () => {
    const { service, row, docker, deploymentRepo } = setup();
    deploymentRepo.activate.mockImplementationOnce(async () => Object.assign(row, { status: 'DEPLOYED', buildStep: null, failureReason: null }));
    deploymentRepo.findById.mockImplementation(async () => row as never);
    docker.promoteContainer.mockRejectedValueOnce(new Error('rename failed'));
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow();
    expect(row).toMatchObject({ status: 'DEPLOYED', failureReason: null, imageTag: 'dropdeploy/shop:d-dep-1' });
    expect(docker.removeImage).not.toHaveBeenCalled();
  });

  it('a run whose deployment was deleted mid-build still removes the image it tagged', async () => {
    const { service, docker, deploymentRepo } = setup();
    deploymentRepo.markFailed.mockResolvedValueOnce(false); // the row is gone; findById finds nothing
    docker.waitUntilReady.mockRejectedValueOnce(new Error('The app did not start listening within 60s.'));
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow();
    expect(docker.removeImage).toHaveBeenCalledWith('dropdeploy/shop:d-dep-1');
  });

  it('rollback: the image is gone', async () => {
    const { service, row } = setup({ rollbackOfId: 'dep-0' });
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow();
    expect(row).toMatchObject({ buildStep: 'STARTING', failureReason: expect.stringContaining('no longer has an image') });
  });

  it('timeout: the worker aborted the job', async () => {
    const { service, row, docker } = setup();
    const controller = new AbortController();
    docker.buildImage.mockImplementationOnce(async () => {
      controller.abort();
      throw new Error('The operation was aborted');
    });
    await expect(service.buildAndDeploy('dep-1', controller.signal)).rejects.toThrow();
    expect(row).toMatchObject({ buildStep: 'BUILDING_IMAGE', failureReason: 'Stopped after 15 minutes, the longest a build may run.' });
  });

  it('timeout: an abort that lands after the image is built starts no container and removes the tag', async () => {
    const { service, row, docker } = setup();
    const controller = new AbortController();
    docker.imageSize.mockImplementationOnce(async () => {
      controller.abort();
      return 100 * 1024 * 1024;
    });
    await expect(service.buildAndDeploy('dep-1', controller.signal)).rejects.toThrow();
    expect(row).toMatchObject({ status: 'FAILED', buildStep: 'BUILDING_IMAGE', failureReason: 'Stopped after 15 minutes, the longest a build may run.' });
    expect(docker.startContainer).not.toHaveBeenCalled();
    expect(docker.removeImage).toHaveBeenCalledWith('dropdeploy/shop:d-dep-1');
  });

  it('timeout: an abort once the candidate started ends the readiness wait and removes the candidate', async () => {
    const { service, row, docker } = setup();
    const controller = new AbortController();
    docker.startContainer.mockImplementationOnce(async () => {
      controller.abort();
      return 4000;
    });
    // As the real one: an aborted signal ends the wait at once.
    docker.waitUntilReady.mockImplementationOnce(async (...args: unknown[]) => {
      (args[3] as AbortSignal).throwIfAborted();
      return undefined;
    });
    await expect(service.buildAndDeploy('dep-1', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    const candidate = candidateContainerName('shop', 'dep-1');
    expect(docker.startContainer).toHaveBeenCalledWith(expect.objectContaining({ containerName: candidate, signal: controller.signal }));
    expect(docker.waitUntilReady).toHaveBeenCalledWith(candidate, 4000, expect.any(Number), controller.signal);
    expect(docker.stopAndRemoveContainer).toHaveBeenCalledWith(candidate);
    expect(docker.promoteContainer).not.toHaveBeenCalled();
    expect(row).toMatchObject({ status: 'FAILED', buildStep: 'STARTING', failureReason: 'Stopped after 15 minutes, the longest a build may run.' });
    expect(docker.removeImage).toHaveBeenCalledWith('dropdeploy/shop:d-dep-1');
  });

  it('timeout: an abort during static extraction publishes nothing and removes the staged files', async () => {
    const { service, row, docker, deploymentRepo } = setup({ project: { type: 'REACT', useStaticHosting: true } });
    const controller = new AbortController();
    const staged = path.join(WORK_DIR, 'shop.next-dep-1');
    docker.extractStaticFiles.mockImplementationOnce(async (...args: unknown[]) => {
      fs.mkdirSync(args[1] as string, { recursive: true });
      controller.abort();
      (args[2] as AbortSignal).throwIfAborted();
      return undefined;
    });
    await expect(service.buildAndDeploy('dep-1', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(docker.extractStaticFiles).toHaveBeenCalledWith('dropdeploy/shop:latest', staged, controller.signal);
    expect(fs.existsSync(staged)).toBe(false);
    expect(deploymentRepo.activate).not.toHaveBeenCalled();
    expect(row).toMatchObject({ status: 'FAILED', buildStep: 'EXTRACTING', failureReason: 'Stopped after 15 minutes, the longest a build may run.' });
  });

  it('a platform slug, and a project with no repository', async () => {
    const reserved = setup({ project: { slug: 'caddy' } });
    await expect(reserved.service.buildAndDeploy('dep-1')).resolves.toBeNull();
    expect(reserved.row).toMatchObject({ status: 'FAILED', failureReason: expect.stringContaining('reserved for the platform') });

    const noRepo = setup({ project: { githubUrl: null } });
    mockPublish.mockClear();
    await expect(noRepo.service.buildAndDeploy('dep-1')).resolves.toBeNull();
    expect(noRepo.row).toMatchObject({ status: 'FAILED', failureReason: 'The project has no repository to build from.' });
    expect(mockPublish.mock.calls).toEqual([['build:dep-1', JSON.stringify({ at: 0, done: true })]]);
  });

  it('tells the notification hooks once the final status is written', async () => {
    const statuses: unknown[] = [];
    const failed = setup();
    failed.git.ensureRepo.mockRejectedValueOnce(new Error('fatal: boom'));
    mockFinished.mockReset().mockImplementationOnce(async () => { statuses.push(failed.row.status); });
    await expect(failed.service.buildAndDeploy('dep-1')).rejects.toThrow();

    const reserved = setup({ project: { slug: 'caddy' } });
    mockFinished.mockImplementationOnce(async () => { statuses.push(reserved.row.status); });
    await reserved.service.buildAndDeploy('dep-1');
    expect(statuses).toEqual(['FAILED', 'FAILED']);

    const live = setup();
    mockFinished.mockReset();
    await live.service.buildAndDeploy('dep-1');
    expect(mockFinished).toHaveBeenCalledTimes(1);
    expect(mockFinished.mock.invocationCallOrder[0]).toBeGreaterThan(live.deploymentRepo.activate.mock.invocationCallOrder[0]);
  });

  it('a deployment that succeeds records no reason', async () => {
    const { service, row } = setup();
    await expect(service.buildAndDeploy('dep-1')).resolves.toMatchObject({ servingMethod: 'CONTAINER' });
    expect(row.failureReason).toBeNull();
  });

  it('a worker restart mid-build, and the hooks and open log streams hear about each one', async () => {
    mockPrisma.deployment.findMany.mockResolvedValueOnce([{ id: 'dep-a' }, { id: 'dep-b' }] as never);
    await expect(new DeploymentRepository().markBuildingAsFailed()).resolves.toEqual(['dep-a', 'dep-b']);
    expect(mockPrisma.deployment.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['dep-a', 'dep-b'] }, status: 'BUILDING' },
      data: expect.objectContaining({ status: 'FAILED', failureReason: expect.stringContaining('build server restarted') }),
    });
    mockPrisma.deployment.findMany.mockClear();

    const repo = { markBuildingAsFailed: async () => ['dep-a', 'dep-b'], findAllOrphanedQueuedDeployments: async () => [] };
    mockFinished.mockReset();
    mockPublish.mockClear();
    await new DeploymentService(repo as never, {} as never, {} as never, {} as never, {} as never, {} as never).recoverStuckDeployments();
    expect(mockFinished.mock.calls).toEqual([['dep-a'], ['dep-b']]);
    // Streams count again from 0, where the job's re-run starts its output.
    const restart = JSON.stringify({ at: 0, restart: true });
    expect(mockPublish.mock.calls).toEqual([['build:dep-a', restart], ['build:dep-b', restart]]);
  });

  it('a static site going live tells the hooks after it is activated', async () => {
    const { service, deploymentRepo, docker } = setup({ project: { type: 'REACT', useStaticHosting: true } });
    docker.extractStaticFiles.mockImplementationOnce((async (_image: string, dir: string) => { fs.mkdirSync(dir); }) as never);
    mockFinished.mockReset();
    await expect(service.buildAndDeploy('dep-1')).resolves.toMatchObject({ servingMethod: 'STATIC_FILES' });
    expect(mockFinished).toHaveBeenCalledWith('dep-1');
    expect(mockFinished.mock.invocationCallOrder[0]).toBeGreaterThan(deploymentRepo.activate.mock.invocationCallOrder[0]);
    // A container from before a switch to static hosting keeps serving through its grace period.
    expect(docker.retireLiveContainer).toHaveBeenCalledWith('shop');
    expect(docker.stopAndRemoveContainer).not.toHaveBeenCalled();
  });

  it('a deployment going live that ends a Down incident tells the hooks, from both the container and the static path', async () => {
    const incident = { unhealthySince: new Date('2026-11-30T09:00:00Z'), healthAlertedAt: new Date('2026-11-30T09:02:00Z') };
    const container = setup();
    container.deploymentRepo.activate.mockResolvedValueOnce({ deployment: container.row, endedIncident: incident } as never);
    mockRecovered.mockReset().mockReturnValueOnce(new Promise(() => {})); // a queue that never answers cannot hold up the deploy
    await expect(container.service.buildAndDeploy('dep-1')).resolves.toMatchObject({ servingMethod: 'CONTAINER' });
    expect(mockRecovered.mock.calls).toEqual([[expect.objectContaining({ id: 'p1', slug: 'shop' }), incident]]);

    const staticSite = setup({ project: { type: 'REACT', useStaticHosting: true } });
    staticSite.docker.extractStaticFiles.mockImplementationOnce((async (_image: string, dir: string) => { fs.mkdirSync(dir); }) as never);
    staticSite.deploymentRepo.activate.mockResolvedValueOnce({ deployment: staticSite.row, endedIncident: incident } as never);
    mockRecovered.mockClear();
    await expect(staticSite.service.buildAndDeploy('dep-1')).resolves.toMatchObject({ servingMethod: 'STATIC_FILES' });
    expect(mockRecovered).toHaveBeenCalledTimes(1);

    const healthy = setup();
    healthy.deploymentRepo.activate.mockResolvedValueOnce({ deployment: healthy.row, endedIncident: null } as never);
    mockRecovered.mockClear();
    await healthy.service.buildAndDeploy('dep-1');
    expect(mockRecovered).not.toHaveBeenCalled();
  });

  it('activate() returns the Down incident it cleared, read in its own transaction', async () => {
    const incident = { unhealthySince: new Date('2026-11-30T09:00:00Z'), healthAlertedAt: null };
    const args = { deploymentId: 'dep-1', projectId: 'p1', subdomain: 'shop', data: {}, deploymentCreatedAt: new Date() };
    // The two project.updateMany calls are the stop clear, then the Down clear.
    const downClear = (count: number) => mockPrisma.project.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count });

    mockPrisma.project.findUnique.mockResolvedValueOnce(incident);
    downClear(1);
    await expect(new DeploymentRepository().activate(args)).resolves.toMatchObject({ endedIncident: incident });
    expect(mockPrisma.project.findUnique).toHaveBeenCalledWith({ where: { id: 'p1' }, select: { unhealthySince: true, healthAlertedAt: true } });

    // A health sweep cleared it between the read and the clear: the sweep reports it, not the deploy.
    mockPrisma.project.findUnique.mockResolvedValueOnce(incident);
    downClear(0);
    await expect(new DeploymentRepository().activate(args)).resolves.toMatchObject({ endedIncident: null });

    mockPrisma.project.findUnique.mockResolvedValueOnce({ unhealthySince: null, healthAlertedAt: incident.unhealthySince });
    await expect(new DeploymentRepository().activate(args)).resolves.toMatchObject({ endedIncident: null });
  });

  it('an upload that cannot be extracted', async () => {
    const row: Record<string, unknown> = {};
    const repo = { create: async () => ({ id: 'dep-u' }), update: async (_id: string, data: Record<string, unknown>) => Object.assign(row, data) };
    const service = new UploadDeployService(repo as never, { findStopState: async () => null });
    await expect(service.deploy(Buffer.from('not a zip'), 'zip', { id: 'p1', slug: 'site' } as never)).rejects.toThrow();
    expect(row).toMatchObject({ status: 'FAILED', failureReason: 'Invalid or corrupted zip file' });
  });

  it("an upload the server cannot write, with the server's directory cut from the log too", async () => {
    jest.spyOn(fs.promises, 'writeFile').mockRejectedValueOnce(new Error(`ENOSPC: no space left on device, open '${WORK_DIR}/site.staging-1/index.html'`));
    const row: Record<string, unknown> = {};
    const repo = { create: async () => ({ id: 'dep-u' }), update: async (_id: string, data: Record<string, unknown>) => Object.assign(row, data) };
    const service = new UploadDeployService(repo as never, { findStopState: async () => null });
    await expect(service.deploy(Buffer.from('<h1>hi</h1>'), 'html', { id: 'p1', slug: 'site' } as never)).rejects.toThrow('ENOSPC');
    expect(row).toMatchObject({ status: 'FAILED', failureReason: "ENOSPC: no space left on device, open 'site.staging-1/index.html'" });
    expect(row.buildLog).toBe(row.failureReason);
  });

  it('retrying clears the old reason and queues the deployment again', async () => {
    const row = { id: 'dep-1', projectId: 'p1', status: 'FAILED', buildStep: 'BUILDING_IMAGE', failureReason: 'boom', project: { userId: 'u1' } };
    const repo = {
      findByIdWithProject: async () => row,
      update: jest.fn(async (_id: string, data: Record<string, unknown>) => Object.assign(row, data)),
      findBuildingDeployment: async () => null,
    };
    const queue = { add: jest.fn() };
    const service = new DeploymentService(repo as never, { findStopState: async () => null } as never, queue as never, {} as never, {} as never, {} as never);
    await service.retryFailedDeployment('dep-1', 'u1');
    expect(row).toMatchObject({ status: 'QUEUED', buildStep: null, failureReason: null });
    expect(queue.add).toHaveBeenCalledWith({ deploymentId: 'dep-1', projectId: 'p1' });
  });

  it.each(['DEPLOYED', 'BUILDING', 'CANCELLED'])('a run on a %s deployment does nothing: it is live, another run has it, or it was cancelled', async (status) => {
    const { service, row, docker, git, deploymentRepo } = setup();
    Object.assign(row, { status, buildLog: 'its log', imageTag: 'dropdeploy/shop:d-dep-1' });
    const before = { ...row };
    mockFinished.mockReset();
    await expect(service.buildAndDeploy('dep-1')).resolves.toBeNull();
    expect(row).toEqual(before);
    for (const fn of [deploymentRepo.update, deploymentRepo.markFailed, deploymentRepo.activate, git.ensureRepo, docker.removeImage, mockFinished]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it.each(['QUEUED', 'FAILED'])('a run on a %s deployment builds it', async (status) => {
    const { service, row } = setup();
    row.status = status;
    await expect(service.buildAndDeploy('dep-1')).resolves.toMatchObject({ servingMethod: 'CONTAINER' });
  });

  it("a job run again starts clean: the earlier attempt's reason goes, and a new failure records its own", async () => {
    const earlier = { status: 'FAILED', buildStep: 'BUILDING_IMAGE', failureReason: 'Stopped after 15 minutes, the longest a build may run.', buildLog: 'old log', completedAt: new Date(0) };

    const ok = setup();
    Object.assign(ok.row, earlier);
    await expect(ok.service.buildAndDeploy('dep-1')).resolves.toMatchObject({ servingMethod: 'CONTAINER' });
    expect(ok.deploymentRepo.claimForBuild).toHaveBeenCalledWith('dep-1', ok.row.createdAt);
    expect(ok.row).toMatchObject({ failureReason: null, completedAt: null });

    const failed = setup();
    Object.assign(failed.row, earlier);
    failed.git.ensureRepo.mockRejectedValueOnce(new Error('fatal: boom'));
    await expect(failed.service.buildAndDeploy('dep-1')).rejects.toThrow();
    expect(failed.row).toMatchObject({ status: 'FAILED', buildStep: 'CLONING', failureReason: 'fatal: boom' });
    expect((failed.row.completedAt as Date).getTime()).toBeGreaterThan(0);
  });

  it("an attempt is claimed only from QUEUED, or FAILED with no newer deployment; going live clears an earlier reason; a failure can't overwrite a live row", async () => {
    const row: Record<string, unknown> = { status: 'FAILED', buildStep: 'BUILDING_IMAGE', failureReason: 'Stopped after 15 minutes, the longest a build may run.' };
    mockPrisma.deployment.update.mockImplementationOnce(async ({ data }) => Object.assign(row, data));
    await new DeploymentRepository().activate({ deploymentId: 'dep-1', projectId: 'p1', subdomain: 'shop', data: {}, deploymentCreatedAt: new Date() });
    expect(row).toMatchObject({ status: 'DEPLOYED', buildStep: null, failureReason: null, subdomain: 'shop' });

    mockPrisma.deployment.updateMany.mockResolvedValueOnce({ count: 0 });
    const createdAt = new Date('2026-11-30T10:00:00Z');
    await expect(new DeploymentRepository().claimForBuild('dep-1', createdAt)).resolves.toBe(false);
    expect(mockPrisma.deployment.updateMany).toHaveBeenLastCalledWith({
      where: {
        id: 'dep-1',
        // A FAILED row is claimed only while its project has no deployment created after it.
        OR: [{ status: 'QUEUED' }, { status: 'FAILED', project: { deployments: { none: { createdAt: { gt: createdAt } } } } }],
      },
      data: { status: 'BUILDING', buildStep: null, failureReason: null, buildLog: null, completedAt: null, startedAt: expect.any(Date) },
    });

    mockPrisma.deployment.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(new DeploymentRepository().markFailed('dep-1', { failureReason: 'boom' })).resolves.toBe(false);
    expect(mockPrisma.deployment.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'dep-1', status: { not: 'DEPLOYED' } },
      data: { failureReason: 'boom', status: 'FAILED' },
    });
  });
});

describe('the lists owners, mentors and admins read carry the step and reason', () => {
  const selected = (fn: jest.Mock) => JSON.stringify((fn.mock.calls[0] as unknown[])[0]);

  it("a project's deployment list (owner, mentor and admin history)", async () => {
    await new DeploymentRepository().findByProjectId('p1');
    expect(selected(mockPrisma.deployment.findMany)).toMatch(/"buildStep":true.*"failureReason":true/);
    expect(selected(mockPrisma.deployment.findMany)).not.toContain('buildLog');
  });

  it("a batch's projects (mentor batch page) and the admin projects table", async () => {
    await new CohortRepository().listProjects('c1');
    expect(selected(mockPrisma.project.findMany)).toMatch(/"deployments":\{.*"buildStep":true,"failureReason":true/);
    mockPrisma.project.findMany.mockClear();
    await new ProjectRepository().findAll();
    expect(selected(mockPrisma.project.findMany)).toMatch(/"deployments":\{.*"buildStep":true,"failureReason":true/);
  });
});

describe('the build log', () => {
  it('hides each line of a multi-line env value, as the failure reason does', async () => {
    const service = new DockerService({ socketPath: '/nonexistent.sock' });
    const docker = service['docker'];
    jest.spyOn(docker, 'buildImage').mockResolvedValue({});
    jest.spyOn(docker.modem, 'followProgress').mockImplementation((...args: unknown[]) => {
      const [, done, progress] = args as [unknown, (err: null, out: unknown[]) => void, (e: { stream: string }) => void];
      progress({ stream: 'key: -----BEGIN KEY-----\n' });
      progress({ stream: 'abcdef123456\n' });
      done(null, []);
    });
    jest.spyOn(docker, 'getImage').mockReturnValue({ inspect: async () => ({}) });
    const lines: string[] = [];
    const contextDir = fs.mkdtempSync(path.join(WORK_DIR, 'ctx-'));
    await service.buildImage({ slug: 'shop', type: 'NODEJS' }, contextDir, {}, ['-----BEGIN KEY-----\nabcdef123456\n-----END KEY-----'], (l: string) => lines.push(l));
    expect(lines.join('')).toContain('key: [REDACTED]');
    expect(lines.join('')).not.toMatch(/BEGIN KEY|abcdef123456/);
  });

  it('goes out to log streams line by line, each with where it starts in the stored log, then the end with where that log ends', async () => {
    const { service, row, docker, deploymentRepo } = setup();
    let finalLog = '';
    deploymentRepo.activate.mockImplementationOnce(async (...args: unknown[]) => {
      finalLog = (args[0] as { data: { buildLog: string } }).data.buildLog;
      return row;
    });
    docker.buildImage.mockImplementationOnce(async (...args: unknown[]) => {
      const onLog = args[4] as (line: string) => void;
      onLog('step 1\n');
      onLog('step 2\n');
      return 'dropdeploy/shop:latest';
    });
    mockPublish.mockClear();

    await service.buildAndDeploy('dep-1');

    expect(mockPublish.mock.calls.every(([channel]) => channel === 'build:dep-1')).toBe(true);
    const messages = mockPublish.mock.calls.map(([, message]) => JSON.parse(message) as { at: number; text?: string; done?: true });
    let at = 0;
    for (const message of messages.slice(0, -1)) {
      expect(message.at).toBe(at);
      at += message.text!.length;
    }
    expect(messages.map((message) => message.text ?? '').join('')).toBe(finalLog);
    expect(finalLog).toContain('step 1\nstep 2\n');
    expect(messages.at(-1)).toEqual({ at: finalLog.length, done: true });
  });

  it('is written about every 2 s while new output arrives, one write at a time, and the final write lands last', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    try {
      const { service, row, docker, deploymentRepo } = setup();
      const order: string[] = [];
      let landWrite!: () => void;
      deploymentRepo.saveBuildLog
        .mockImplementationOnce(async (_id, log) => { order.push(log); })
        .mockImplementationOnce((_id, log) => new Promise<void>((resolve) => { landWrite = () => { order.push(log); resolve(); }; }));
      let finalLog = '';
      deploymentRepo.activate.mockImplementationOnce(async (...args: unknown[]) => {
        finalLog = (args[0] as { data: { buildLog: string } }).data.buildLog;
        order.push('final');
        return row;
      });
      docker.buildImage.mockImplementationOnce(async (...args: unknown[]) => {
        const onLog = args[4] as (line: string) => void;
        onLog('step 1\n');
        await jest.advanceTimersByTimeAsync(2_000);
        await jest.advanceTimersByTimeAsync(4_000); // no new output, so no write
        expect(deploymentRepo.saveBuildLog).toHaveBeenCalledTimes(1);
        onLog('step 2\n');
        await jest.advanceTimersByTimeAsync(2_000); // this write stays in flight
        onLog('step 3\n');
        await jest.advanceTimersByTimeAsync(10_000);
        expect(deploymentRepo.saveBuildLog).toHaveBeenCalledTimes(2);
        return 'dropdeploy/shop:latest';
      });
      // Lands the write in flight only after everything already queued has run, i.e. once the build waits for it.
      docker.waitUntilReady.mockImplementationOnce(async () => { setImmediate(() => landWrite()); return undefined; });

      await service.buildAndDeploy('dep-1');
      await jest.advanceTimersByTimeAsync(10_000);

      expect(deploymentRepo.saveBuildLog).toHaveBeenCalledTimes(2);
      expect(order).toEqual([expect.stringMatching(/step 1\n$/), expect.stringMatching(/step 1\nstep 2\n$/), 'final']);
      expect(finalLog).toMatch(/step 1\nstep 2\nstep 3\n[\s\S]*switching traffic/);
    } finally {
      jest.useRealTimers();
    }
  });
});
