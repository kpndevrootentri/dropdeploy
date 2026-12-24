import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const WORK_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'slim-next-'));
Object.assign(process.env, {
  DATABASE_URL: 'postgresql://x@localhost/x',
  JWT_SECRET: 'x'.repeat(32),
  ENV_ENCRYPTION_KEY: '0'.repeat(64),
  BASE_DOMAIN: 'app.test',
  NEXT_PUBLIC_BASE_DOMAIN: 'app.test',
  STATIC_SERVE_DIR: WORK_DIR,
  PROJECTS_DIR: '/srv/projects',
});

jest.mock('@/lib/redis', () => ({ getRedisConnection: () => ({ publish: async () => 1 }) }));
jest.mock('@/services/git-provider', () => ({ gitProviderService: { getTokenForDeployment: async () => null } }));
jest.mock('@/lib/type-detector', () => ({ detectFromFiles: async () => null }));
jest.mock('@/services/deployment/package-scanner', () => ({ scanPackages: async () => ({ blocked: [] }) }));
jest.mock('@/lib/prisma', () => ({ prisma: {} }));
jest.mock('@/services/notification', () => ({ notificationService: { deploymentFinished: async () => undefined, siteRecovered: async () => undefined } }));

// Required, not imported: the env above must be set before the services read their config.
/* eslint-disable @typescript-eslint/no-require-imports */
const { DeploymentService } = require('@/services/deployment/deployment.service');
const { DEV_PACKAGES_NEEDED } = require('@/services/docker/dev-packages');
/* eslint-enable @typescript-eslint/no-require-imports */

afterAll(() => fs.rmSync(WORK_DIR, { recursive: true, force: true }));

fs.writeFileSync(path.join(WORK_DIR, 'package.json'), JSON.stringify({
  scripts: { build: 'next build', start: 'next start' },
  dependencies: { next: '15.0.0', react: '19.0.0' },
  devDependencies: { eslint: '9.0.0', dotenv: '16.0.0' },
}));
fs.writeFileSync(path.join(WORK_DIR, 'package-lock.json'), '{}');

/** A Next.js deploy through buildAndDeploy, with Docker and git stubbed out. */
function setup() {
  const row: Record<string, unknown> = { id: 'dep-1', projectId: 'p1', status: 'QUEUED', buildStep: null, rollbackOfId: null, createdAt: new Date('2026-12-24T10:00:00Z') };
  const project = { id: 'p1', slug: 'shop', type: 'NEXTJS', useStaticHosting: false, githubUrl: 'https://github.com/o/shop', branch: 'main', source: 'GITHUB', userId: 'u1' };
  const deploymentRepo = {
    findByIdWithProject: jest.fn(async () => ({ ...row, project })),
    findById: jest.fn(async () => null),
    update: jest.fn(async (_id: string, data: Record<string, unknown>) => Object.assign(row, data)),
    saveBuildLog: jest.fn(async () => undefined),
    claimForBuild: jest.fn(async () => true),
    markFailed: jest.fn(async (_id: string, data: Record<string, unknown>) => { Object.assign(row, data, { status: 'FAILED' }); return true; }),
    // Going live saves the build log with the row, as the real one does.
    activate: jest.fn(async (args: { data: Record<string, unknown> }) => { Object.assign(row, args.data); return { endedIncident: null }; }),
    findActiveContainerPorts: jest.fn(async () => []),
    findWithRetainedImages: jest.fn(async () => []),
    lastDeployedLogContains: jest.fn(async () => false),
  };
  const docker = {
    buildImage: jest.fn(async () => 'dropdeploy/shop:latest'),
    imageSize: jest.fn(async () => 100 * 1024 * 1024),
    tagForDeployment: jest.fn(async () => 'dropdeploy/shop:d-dep-1'),
    startContainer: jest.fn(async () => 4000),
    waitUntilReady: jest.fn(async () => undefined),
    promoteContainer: jest.fn(async () => undefined),
    stopAndRemoveContainer: jest.fn(async () => undefined),
    removeSupersededImages: jest.fn(async () => undefined),
    removeImage: jest.fn(async () => undefined),
    getContainerLogs: jest.fn(async (): Promise<string | null> => ''),
  };
  const git = { getWorkDir: jest.fn(() => WORK_DIR), ensureRepo: jest.fn(async () => ({ workDir: WORK_DIR, commitHash: 'abc1234' })) };
  const envVar = { resolveForDeployment: jest.fn(async () => ({})) };
  const packageRules = { findAll: jest.fn(async () => []) };
  const service = new DeploymentService(deploymentRepo as never, { findStopState: async () => null } as never, {} as never, docker as never, git as never, envVar as never, undefined, packageRules);
  const pruneFlags = () => docker.buildImage.mock.calls.map((call: unknown[]) => Boolean((call[6] as { pruneDev?: string[] | null } | undefined)?.pruneDev));
  return { service, row, docker, deploymentRepo, pruneFlags };
}

const crashed = (output: string) => new Error(`The app exited during startup (exit code 1).\n${output}`);

describe('a slim Next.js deploy', () => {
  it('hands the dev package names to the image build, which decides after the build', async () => {
    const { service, row, docker, deploymentRepo } = setup();
    await service.buildAndDeploy('dep-1');
    expect(docker.buildImage.mock.calls.map((call: unknown[]) => call[6])).toEqual([{ pruneDev: ['eslint', 'dotenv'] }]);
    expect(deploymentRepo.lastDeployedLogContains).toHaveBeenCalledWith('p1', row.createdAt, DEV_PACKAGES_NEEDED);
    expect(row.buildLog).toContain('Dev packages: checked after the build.');
    expect(row.buildLog).not.toContain(DEV_PACKAGES_NEEDED);
  });

  it('builds full straight away when the last deploy needed dev packages, and says so', async () => {
    const { service, row, deploymentRepo, pruneFlags } = setup();
    deploymentRepo.lastDeployedLogContains.mockResolvedValueOnce(true);
    await service.buildAndDeploy('dep-1');
    expect(pruneFlags()).toEqual([false]);
    expect(row.buildLog).toContain('Kept dev packages: the last deploy needed one while running.');
    // So the deploy after this one remembers too.
    expect(row.buildLog).toContain(DEV_PACKAGES_NEEDED);
  });

  it('rebuilds with dev packages once when the app crashes on a missing dev package, then goes live', async () => {
    const { service, row, docker, pruneFlags } = setup();
    docker.waitUntilReady.mockRejectedValueOnce(crashed("Error: Cannot find module 'dotenv/config'"));
    await expect(service.buildAndDeploy('dep-1')).resolves.toMatchObject({ servingMethod: 'CONTAINER' });
    expect(pruneFlags()).toEqual([true, false]);
    expect(docker.startContainer).toHaveBeenCalledTimes(2);
    expect(row.buildLog).toContain('The app could not load dotenv, which is not under dependencies, so the dev packages left out may hold it.');
    expect(row.buildLog).toContain(DEV_PACKAGES_NEEDED);
    expect(row.buildLog).not.toContain('The previous deployment is still live.');
  });

  it.each([
    ['a dev command the shell cannot find', 'sh: 1: eslint: not found', 'eslint'],
    ['a package package.json does not declare', "Error: Cannot find module 'left-pad'", 'left-pad'],
  ])('rebuilds for %s', async (_, output, name) => {
    const { service, row, docker, pruneFlags } = setup();
    docker.waitUntilReady.mockRejectedValueOnce(crashed(output));
    await expect(service.buildAndDeploy('dep-1')).resolves.toMatchObject({ servingMethod: 'CONTAINER' });
    expect(pruneFlags()).toEqual([true, false]);
    expect(row.buildLog).toContain(`could not load ${name}`);
  });

  it('finds a missing package above the error message, in a 200-line tail', async () => {
    const { service, docker, pruneFlags } = setup();
    docker.waitUntilReady.mockRejectedValueOnce(crashed('    at Module._load (node:internal/modules/cjs/loader:1)'));
    docker.getContainerLogs.mockResolvedValueOnce("Error: Cannot find module 'dotenv'\n    at Module._load");
    await service.buildAndDeploy('dep-1');
    expect(docker.getContainerLogs).toHaveBeenCalledWith(expect.any(String), 200);
    expect(pruneFlags()).toEqual([true, false]);
  });

  it("keeps the slim build's .dockerignore for the rebuild, and removes it at the end", async () => {
    const { service, docker } = setup();
    const ignore = path.join(WORK_DIR, '.dockerignore');
    let seenByRebuild = false;
    docker.buildImage
      .mockImplementationOnce(async () => { fs.writeFileSync(ignore, 'node_modules\n'); return 'dropdeploy/shop:latest'; })
      .mockImplementationOnce(async () => { seenByRebuild = fs.existsSync(ignore); return 'dropdeploy/shop:latest'; });
    docker.waitUntilReady.mockRejectedValueOnce(crashed("Error: Cannot find module 'dotenv'"));
    await service.buildAndDeploy('dep-1');
    expect(seenByRebuild).toBe(true);
    expect(fs.existsSync(ignore)).toBe(false);
  });

  it.each([
    ['a crash that names no dev package', crashed('Error: listen EADDRINUSE: address already in use :::3000')],
    ['an app that never listens', new Error('The app did not start listening on 0.0.0.0:3000 within 90s.')],
    ['a missing package under dependencies, which the prune kept', crashed("Error: Cannot find module 'next/dist/bin/next'")],
  ])('fails as before, with no rebuild, on %s', async (_, err) => {
    const { service, row, docker, pruneFlags } = setup();
    docker.waitUntilReady.mockRejectedValueOnce(err);
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow(err.message);
    expect(pruneFlags()).toEqual([true]);
    expect(docker.startContainer).toHaveBeenCalledTimes(1);
    expect(row.buildLog).toContain('The previous deployment is still live.');
  });

  it('reports the original crash, with no rebuild, when too little of the job is left', async () => {
    const { service, row, docker, pruneFlags } = setup();
    // jobStartedAt: the job began long enough ago that a rebuild and a second start would not fit.
    jest.spyOn(Date, 'now').mockReturnValueOnce(Date.now() - 14 * 60_000);
    const err = crashed("Error: Cannot find module 'dotenv'");
    docker.waitUntilReady.mockRejectedValueOnce(err);
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow(err.message);
    expect(pruneFlags()).toEqual([true]);
    expect(row.buildLog).toContain('too little time is left to rebuild with dev packages');
    expect(row.buildLog).toContain('The previous deployment is still live.');
  });

  it('fails after one rebuild when the full image does not start either', async () => {
    const { service, row, docker, pruneFlags } = setup();
    docker.waitUntilReady
      .mockRejectedValueOnce(crashed("Error: Cannot find module 'eslint'"))
      .mockRejectedValueOnce(crashed('TypeError: x is not a function'));
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow('x is not a function');
    expect(pruneFlags()).toEqual([true, false]);
    expect(row.buildLog).toContain('The previous deployment is still live.');
    // The slim image, untagged by the rebuild.
    expect(docker.removeSupersededImages).toHaveBeenCalledWith('shop');
  });

  it('says the previous deployment is still live when the rebuild itself fails', async () => {
    const { service, row, docker } = setup();
    docker.waitUntilReady.mockRejectedValueOnce(crashed("Error: Cannot find module 'eslint'"));
    docker.buildImage.mockResolvedValueOnce('dropdeploy/shop:latest').mockRejectedValueOnce(new Error('npm ci failed'));
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow('npm ci failed');
    expect(row.buildLog).toContain('The previous deployment is still live.');
    expect(docker.removeSupersededImages).toHaveBeenCalledWith('shop');
  });
});
