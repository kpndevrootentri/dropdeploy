/**
 * Docker service: build images from project context and run containers (PRD §5.4).
 */

import Docker from 'dockerode';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import type { Readable } from 'stream';
import * as tarStream from 'tar-stream';
import type { Project } from '@prisma/client';
import { ONE_CLICK_WORDPRESS_IMAGE } from './one-click-wordpress';
import { getConfig } from '@/lib/config';
import { createLogger } from '@/lib/logger';
import { assertNotPlatformResource, candidatePrefixFor } from '@/lib/docker-ops';
import { demuxLogs } from '@/lib/container-logs';
import { buildkitTraceText } from '@/lib/buildkit-trace';
import { diskUsageFromDf, siteDiskUsageFromDf, SITE_FOLDER, type DiskUsage, type RawDiskUsage, type SiteDiskUsage } from '@/lib/disk-usage';
import { folderSizes } from '@/lib/dir-size';
import { containerUsageFromStats, type ContainerUsage, type RawContainerStats } from '@/lib/container-usage';
import type { DanglingImage, LabelledContainer } from '@/lib/docker-ops';
import {
  DOCKERFILE_TEMPLATES,
  CONTAINER_PORTS,
  DJANGO_SETTINGS,
  DJANGO_SETTINGS_FILE,
  DJANGO_WSGI,
  DJANGO_WSGI_FILE,
  WORDPRESS_CONFIG,
  WORDPRESS_CONFIG_FILE,
  type DjangoEntry,
  type DockerfileProjectType,
  djangoDockerfile,
  injectBuildArgs,
  withCacheMounts,
  withDevPrune,
} from './dockerfile.templates';
import { packBuildContext } from './build-context';
import { findDjangoEntry } from './django-entry';
import { patchNextConfig } from './nextjs-config-patcher';
import { redact } from '@/services/deployment/failure-reason';
import { readRepoFile, writeRepoFile } from '@/lib/repo-fs';
import { sleep } from '@/lib/utils';

const log = createLogger('docker');

function isPortConflictError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return msg.includes('port is already allocated') || msg.includes('address already in use');
}

/** Docker's "no such container" (404) and "already in that state" (304) replies. */
function isMissingOrUnchanged(err: unknown): boolean {
  const status = (err as { statusCode?: number } | null)?.statusCode;
  return status === 404 || status === 304;
}

// cpus is a hard cap (NanoCpus); cpuShares only weighs containers against each
// other when the CPU is contended, so alone it lets one container take every idle core.
const CONTAINER_RESOURCES: Record<string, { memory: number; cpuShares: number; cpus: number }> = {
  STATIC: { memory: 128 * 1024 * 1024, cpuShares: 256, cpus: 0.5 },
  NODEJS: { memory: 512 * 1024 * 1024, cpuShares: 1024, cpus: 1 },
  NEXTJS: { memory: 1024 * 1024 * 1024, cpuShares: 1024, cpus: 1 },
  DJANGO: { memory: 512 * 1024 * 1024, cpuShares: 512, cpus: 1 },
  REACT: { memory: 128 * 1024 * 1024, cpuShares: 256, cpus: 0.5 },
  FASTAPI: { memory: 512 * 1024 * 1024, cpuShares: 512, cpus: 1 },
  FLASK: { memory: 256 * 1024 * 1024, cpuShares: 512, cpus: 1 },
  VUE: { memory: 128 * 1024 * 1024, cpuShares: 256, cpus: 0.5 },
  SVELTE: { memory: 128 * 1024 * 1024, cpuShares: 256, cpus: 0.5 },
  WORDPRESS: { memory: 256 * 1024 * 1024, cpuShares: 512, cpus: 1 },
};

/** A project type's hard CPU cap as Docker's NanoCpus (billionths of a CPU). */
const nanoCpus = (projectType: string): number => Math.round((CONTAINER_RESOURCES[projectType]?.cpus ?? 1) * 1e9);

/**
 * Network every tenant container joins instead of Docker's default bridge.
 * Inter-container traffic is disabled on it, so one tenant's container cannot
 * reach another's port directly — around the proxy's private-URL gate.
 */
export const TENANT_NETWORK = 'dropdeploy-tenants';

/** The project's live container. */
export const liveContainerName = (slug: string): string => `dropdeploy-${slug}`;

/** A deployment's container while it starts up next to the live one. */
export const candidateContainerName = (slug: string, deploymentId: string): string =>
  `${candidatePrefixFor(slug)}${deploymentId.slice(-8).toLowerCase()}`;

/**
 * Whether the app on 127.0.0.1:port answers HTTP — any status counts, a 500
 * included: the app is up and handling requests. A bare TCP connect is not
 * enough, because Docker's port proxy accepts connections on the host port
 * before the app inside is listening, then drops them.
 * Also the health sweep's probe; the User-Agent lets owners spot it in their logs.
 */
export function answersHttp(port: number, timeoutMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: '/', method: 'GET', timeout: timeoutMs, headers: { 'User-Agent': 'Entrify-HealthCheck' } },
      (res) => {
        // The status is all we need; reading on would keep a streaming body open.
        res.destroy();
        resolve(true);
      },
    );
    req.once('timeout', () => req.destroy());
    req.once('error', () => resolve(false));
    req.end();
  });
}

/** Where each project's persistent volume is mounted inside its container. */
const DATA_MOUNT = '/data';

/** The persistent data volume of a project. */
export const dataVolumeName = (slug: string): string => `dropdeploy-data-${slug}`;

/** Image label naming the project an image was built for. */
const SLUG_LABEL = 'dropdeploy.slug';

/** Whether BUILDKIT_PROJECTS (`*` or comma-separated slugs) builds this project with BuildKit. */
const usesBuildKit = (projects: string | undefined, slug: string): boolean =>
  (projects ?? '').split(',').some((entry) => ['*', slug].includes(entry.trim()));

export interface DockerServiceConfig {
  socketPath?: string;
  memoryLimitBytes?: number;
  cpuShares?: number;
}

export class DockerService {
  private docker: Docker;
  private memoryLimitBytes: number;
  private cpuShares: number;
  /** Set once the daemon refuses a BuildKit build; the worker then builds classic until it restarts. */
  private buildKitRefused = false;
  /** The shared WordPress image's check-and-build in flight, shared so concurrent deploys build it once. */
  private sharedWordPressImage: Promise<string> | null = null;

  constructor (config: DockerServiceConfig = {}) {
    const socketPath =
      config.socketPath ?? getConfig().DOCKER_SOCKET ?? '/var/run/docker.sock';
    this.docker = new Docker({ socketPath });
    this.memoryLimitBytes = config.memoryLimitBytes ?? 512 * 1024 * 1024;
    this.cpuShares = config.cpuShares ?? 1024;
  }

  /**
   * Returns Dockerfile content for the given project type.
   * For NEXTJS projects, injects ARG/ENV lines for NEXT_PUBLIC_* build args.
   * A Django project runs on gunicorn when manage.py names its settings module, else on runserver.
   * Package-cache mounts are kept only for a BuildKit build.
   */
  getDockerfileForProject(
    project: Project,
    { buildArgKeys = [], django = null, buildkit = false, pruneDev = null }: { buildArgKeys?: string[]; django?: DjangoEntry | null; buildkit?: boolean; pruneDev?: string[] | null } = {},
  ): string {
    const cacheId = buildkit ? project.id : null;
    if (project.type === 'DJANGO' && django) return withCacheMounts(djangoDockerfile(django), cacheId);
    let key: keyof typeof DOCKERFILE_TEMPLATES =
      project.type in DOCKERFILE_TEMPLATES ? project.type as keyof typeof DOCKERFILE_TEMPLATES : 'STATIC';
    if (project.type === 'NEXTJS' && project.useStaticHosting) {
      key = 'NEXTJS_STATIC';
    }
    const template = pruneDev && key === 'NEXTJS' ? withDevPrune(DOCKERFILE_TEMPLATES[key], pruneDev) : DOCKERFILE_TEMPLATES[key];
    return withCacheMounts(injectBuildArgs(template, buildArgKeys), cacheId);
  }

  /**
   * Writes Dockerfile to context path, then builds image using dockerode.
   * Context path must contain cloned repo files.
   * buildArgs are passed as Docker build args (used for NEXT_PUBLIC_* vars).
   */
  async buildImage(
    project: Project,
    contextPath: string,
    buildArgs: Record<string, string> = {},
    secretValues: string[] = [],
    onLog?: (line: string) => void,
    signal?: AbortSignal,
    { pruneDev = null }: { pruneDev?: string[] | null } = {},
  ): Promise<string> {
    const imageName = `dropdeploy/${project.slug}:latest`;
    const dockerfilePath = path.join(contextPath, 'Dockerfile');
    const django = project.type === 'DJANGO' ? await findDjangoEntry(contextPath, onLog) : null;
    if (project.type === 'DJANGO' && !django) {
      log.warn('No Django settings module found; using runserver', { slug: project.slug });
      onLog?.('Could not find the settings module: manage.py needs os.environ.setdefault("DJANGO_SETTINGS_MODULE", "<package>.settings"), without assigning the variable elsewhere or changing sys.path, and that module must sit under the repository root. The site runs on manage.py runserver instead of gunicorn.\n');
    }
    if (project.type === 'WORDPRESS') {
      await writeRepoFile(path.join(contextPath, WORDPRESS_CONFIG_FILE), WORDPRESS_CONFIG);
    }
    if (django) {
      await writeRepoFile(path.join(contextPath, DJANGO_SETTINGS_FILE), DJANGO_SETTINGS);
      await writeRepoFile(path.join(contextPath, DJANGO_WSGI_FILE), DJANGO_WSGI);
    }

    // Write .dockerignore to keep .env files and .git out of the image
    await this.writeDockerignore(contextPath, [
      ...(project.type === 'WORDPRESS' ? [WORDPRESS_CONFIG_FILE] : []),
      ...(django ? [DJANGO_SETTINGS_FILE, DJANGO_WSGI_FILE] : []),
    ]);
    // Named in the log: a build or app that reads values from one of these runs without them.
    const envFiles = (await fs.promises.readdir(contextPath)).filter((name) => name.startsWith('.env')).sort();
    if (envFiles.length > 0) {
      onLog?.(`Left out of the build by .dockerignore: ${envFiles.join(', ')}. Set the values the build or app needs under Project → Env Vars.\n`);
    }

    // Patch Next.js config to skip lint/type errors during build;
    // also inject output: 'export' for static builds so the out/ dir is generated
    if (project.type === 'NEXTJS') {
      await patchNextConfig(contextPath, { addStaticExport: project.useStaticHosting });
    }

    log.info('Building image', { imageName });
    const { BUILD_MEMORY_MB, BUILD_CPUS, BUILDKIT_PROJECTS } = getConfig();
    const buildMemory = BUILD_MEMORY_MB * 1024 * 1024;
    const wantsBuildKit = usesBuildKit(BUILDKIT_PROJECTS, project.slug);
    let buildkit = wantsBuildKit && !this.buildKitRefused;
    // Each attempt packs its own context (a stream is read once), after writing its Dockerfile.
    // Stopped once the build is over or the daemon call fails: a walk nothing reads keeps files
    // open, and an error from it has no listener and crashes the worker.
    let context: Readable | undefined;
    const start = async (): Promise<NodeJS.ReadableStream> => {
      await writeRepoFile(dockerfilePath, this.getDockerfileForProject(project, { buildArgKeys: Object.keys(buildArgs), django, buildkit, pruneDev }));
      context = undefined;
      const packed = await packBuildContext(contextPath);
      context = packed;
      return this.docker.buildImage(
        packed,
        {
          t: imageName,
          // Lets removeSupersededImages find this project's images once a
          // rebuild has moved the tag off them.
          labels: { [SLUG_LABEL]: project.slug },
          ...(Object.keys(buildArgs).length > 0 ? { buildargs: buildArgs } : {}),
          // Bound each RUN step. memswap equal to memory means no swap on top.
          // The daemon applies these to the classic builder only.
          memory: buildMemory,
          memswap: buildMemory,
          cpuperiod: 100_000,
          cpuquota: Math.round(BUILD_CPUS * 100_000),
          ...(buildkit ? { version: '2' } : {}),
          // Aborting closes the connection, which makes the daemon cancel the build.
          abortSignal: signal,
        },
      ).catch((err: unknown) => {
        packed.destroy();
        throw err;
      });
    };

    let stream: NodeJS.ReadableStream;
    try {
      stream = await start();
    } catch (err) {
      // Refused before any output (no session, BuildKit off in the daemon): build classic.
      // A failure inside the stream, or a .dockerignore the packer refused (no context), is the project's own and is not retried.
      if (!buildkit || signal?.aborted || !context) throw err;
      // dockerode leaves a refused build's session open (the daemon dropped it ~10 s later on 29.7.2), so stop asking.
      // ponytail: an abort during the context upload leaves its session open the same way; open the session ourselves if that matters.
      this.buildKitRefused = true;
      log.warn('BuildKit build refused; using the classic builder until the worker restarts', { slug: project.slug, error: err instanceof Error ? err.message : String(err) });
      buildkit = false;
      stream = await start();
    }
    if (buildkit) onLog?.('Building with BuildKit\n');
    else if (wantsBuildKit) onLog?.('BuildKit is unavailable; building with the classic builder\n');

    // The same redaction as the failure reason, so a value hidden there is hidden here too.
    const scrub = (text: string): string => redact(text, secretValues);

    await this.followBuild(stream, buildkit, scrub, onLog).finally(() => {
      context?.destroy();
      // Failed builds leave cache too.
      if (buildkit) void this.pruneBuildCache();
    });

    // Verify the image exists (Docker build can "succeed" from stream perspective but fail to produce an image).
    try {
      await this.docker.getImage(imageName).inspect();
    } catch {
      throw new Error(
        'Docker build did not produce an image. For Node.js: ensure package.json has a "start" script (e.g. "node index.js"). Check your repo and try again.'
      );
    }

    return imageName;
  }

  /**
   * The image every one-click WordPress site runs (see one-click-wordpress.ts),
   * built by the first such deploy on this server and reused by every later one.
   * ponytail: a second deploy shares the first's build: it gets no build log, and cancelling the first fails it too; give each its own wait if that matters.
   */
  ensureSharedWordPressImage(onLog?: (line: string) => void, signal?: AbortSignal): Promise<string> {
    this.sharedWordPressImage ??= this.findOrBuildSharedWordPressImage(onLog, signal).finally(() => {
      this.sharedWordPressImage = null;
    });
    return this.sharedWordPressImage;
  }

  private async findOrBuildSharedWordPressImage(onLog?: (line: string) => void, signal?: AbortSignal): Promise<string> {
    const { name, files } = ONE_CLICK_WORDPRESS_IMAGE;
    if (await this.docker.getImage(name).inspect().then(() => true, () => false)) return name;

    onLog?.('Building the shared WordPress image. Only the first site on this server waits for this.\n');
    log.info('Building image', { imageName: name });
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dropdeploy-wordpress-'));
    let context: Readable | undefined;
    try {
      for (const [file, content] of Object.entries(files)) await fs.promises.writeFile(path.join(dir, file), content);
      context = await packBuildContext(dir);
      const { BUILD_MEMORY_MB, BUILD_CPUS } = getConfig();
      const buildMemory = BUILD_MEMORY_MB * 1024 * 1024;
      const stream = await this.docker.buildImage(context, {
        t: name,
        memory: buildMemory,
        memswap: buildMemory,
        cpuperiod: 100_000,
        cpuquota: Math.round(BUILD_CPUS * 100_000),
        abortSignal: signal,
      });
      await this.followBuild(stream, false, (text) => text, onLog);
    } finally {
      context?.destroy();
      await fs.promises.rm(dir, { recursive: true, force: true });
    }
    await this.docker.getImage(name).inspect().catch(() => {
      throw new Error('The shared WordPress image did not build. Try the deploy again; if it fails again, ask an admin.');
    });
    return name;
  }

  /** Follows a build's output to its end; rejects with the build's error and its last 20 lines. */
  private followBuild(
    stream: NodeJS.ReadableStream,
    buildkit: boolean,
    scrub: (text: string) => string,
    onLog?: (line: string) => void,
  ): Promise<void> {
    // The last 20 lines of build output, for the failure message
    const buildLog: string[] = [];
    return new Promise<void>((resolve, reject) => {
      this.docker.modem.followProgress(
        stream,
        (err: Error | null, output: Array<{ stream?: string; error?: string; errorDetail?: { message?: string } }>) => {
          if (err) {
            // dockerode closes a BuildKit build's session when the stream ends, which an aborted one never does.
            if (buildkit) stream.emit('end');
            reject(err);
            return;
          }
          const buildError = output?.find((o) => o.error ?? o.errorDetail);
          if (buildError) {
            const msg = scrub(
              buildError.error ??
              buildError.errorDetail?.message ??
              'Docker build failed',
            );
            const tail = buildLog.slice(-20).join('');
            reject(new Error(`${msg}\n\nBuild output (last 20 lines):\n${tail}`));
            return;
          }
          resolve();
        },
        (event: { stream?: string; error?: string; id?: string; aux?: unknown }) => {
          // BuildKit sends its output as trace events instead of stream lines.
          const output = event.id === 'moby.buildkit.trace' && typeof event.aux === 'string' ? buildkitTraceText(event.aux) : event.stream;
          if (output) {
            const now = new Date();
            const ts = `[${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}:${now.getSeconds().toString().padStart(2, '0')}.${now.getMilliseconds().toString().padStart(3, '0')}]`;
            const formatted = `${ts} ${scrub(output)}`;
            if (buildLog.push(formatted) > 20) buildLog.shift();
            onLog?.(formatted);
          }
        }
      );
    });
  }

  /**
   * Trims the build cache to BUILD_CACHE_MAX_MB, least recently used first;
   * records a running build uses are kept. keep-storage (read as
   * reserved-space from API 1.48) and max-used-space (1.48+) both set the
   * amount kept, so the cap holds whichever the daemon reads. Dialled
   * directly: dockerode's pruneBuilder drops its options, which would prune
   * everything. Never throws.
   */
  async pruneBuildCache(): Promise<void> {
    const bytes = getConfig().BUILD_CACHE_MAX_MB * 1024 * 1024;
    try {
      const result = await new Promise<{ SpaceReclaimed?: number } | undefined>((resolve, reject) => {
        this.docker.modem.dial(
          {
            path: '/build/prune?',
            method: 'POST',
            options: { 'keep-storage': bytes, 'max-used-space': bytes },
            statusCodes: { 200: true, 500: 'server error' },
          },
          (err, data) => (err ? reject(err) : resolve(data as { SpaceReclaimed?: number } | undefined)),
        );
      });
      log.info('Build cache pruned', { maxBytes: bytes, reclaimedBytes: result?.SpaceReclaimed ?? 0 });
    } catch (err) {
      log.warn('Build cache prune failed', { error: err instanceof Error ? err.message : String(err) });
    }
  }

  /**
   * Creates and starts a container from the image under `containerName`;
   * returns the host port. Static projects expose 80, Node/Next expose 3000.
   *
   * Only a stale container of the *same* name is replaced. The project's live
   * container keeps running: a redeploy starts its successor under a
   * candidate name alongside it (see candidateContainerName), waits for it to
   * be ready, switches traffic, and only then retires the old one.
   */
  async startContainer(opts: {
    imageName: string;
    projectType: string;
    slug: string;
    containerName: string;
    envVars?: Record<string, string>;
    excludePorts?: number[];
    signal?: AbortSignal;
  }): Promise<number> {
    const { imageName, projectType, slug, containerName, envVars = {}, excludePorts = [], signal } = opts;
    signal?.throwIfAborted();
    try {
      await this.docker.getImage(imageName).inspect();
    } catch {
      throw new Error(
        `Image ${imageName} was not found. The Docker build likely failed. For Node.js: ensure package.json has a "start" script (e.g. "node index.js") and that the repo builds. Check deployment logs.`
      );
    }

    // A leftover under this exact name (e.g. a candidate from a crashed
    // deploy) is replaced. Never the live container, which has another name.
    await this.stopAndRemoveContainer(containerName);

    await this.ensureTenantNetwork();

    const containerPort = CONTAINER_PORTS[projectType as DockerfileProjectType] ?? 3000;

    // Convert env vars to Docker format: ["KEY=value", ...]
    const envArray = Object.entries({ ...envVars, DROPDEPLOY_DATA_DIR: DATA_MOUNT }).map(
      ([key, value]) => `${key}=${value}`,
    );

    const resources = CONTAINER_RESOURCES[projectType] ?? {
      memory: this.memoryLimitBytes,
      cpuShares: this.cpuShares,
    };

    const tried = new Set<number>(excludePorts);
    for (let attempt = 0; attempt < 3; attempt++) {
      const hostPort = await this.findAvailablePort([...tried]);
      tried.add(hostPort);

      const container = await this.docker.createContainer({
        Image: imageName,
        name: containerName,
        // Set here, not only inherited: a shared image carries no project's label,
        // and the cleanup of leftover candidates and orphans finds containers by it.
        Labels: { [SLUG_LABEL]: slug },
        Env: envArray.length > 0 ? envArray : undefined,
        ExposedPorts: { [`${containerPort}/tcp`]: {} },
        HostConfig: {
          // Loopback only. The in-app proxy reaches containers on 127.0.0.1,
          // and it is the only thing that should: a port published on every
          // interface is reachable from the internet (Docker's iptables rules
          // bypass ufw), skipping the private-URL gate entirely.
          PortBindings: {
            [`${containerPort}/tcp`]: [{ HostIp: '127.0.0.1', HostPort: String(hostPort) }],
          },
          NetworkMode: TENANT_NETWORK,
          // Survives redeploys; everything else in the container is replaced.
          Mounts: [{ Type: 'volume', Source: dataVolumeName(slug), Target: DATA_MOUNT }],
          Memory: resources.memory,
          MemorySwap: resources.memory,
          CpuShares: resources.cpuShares,
          NanoCpus: nanoCpus(projectType),
          // A fork bomb otherwise exhausts the host's PID table.
          PidsLimit: 512,
          SecurityOpt: ['no-new-privileges'],
          // Only what nginx's root master needs (bind :80, drop to its worker
          // user, own its temp dirs). Everything else — raw sockets (ARP/ICMP
          // spoofing on the bridge), mknod, chroot, setfcap, kill — is gone.
          // Non-root apps get none of these at all.
          CapDrop: ['ALL'],
          CapAdd: ['CHOWN', 'SETUID', 'SETGID', 'NET_BIND_SERVICE', 'DAC_OVERRIDE'],
          // json-file logs are otherwise unbounded and fill the host disk.
          LogConfig: { Type: 'json-file', Config: { 'max-size': '10m', 'max-file': '3' } },
          // Come back after crashes (Docker backs off between attempts) and
          // after host reboots; a container an admin stopped stays stopped.
          RestartPolicy: { Name: 'unless-stopped' },
        },
      });

      try {
        // An abort during the calls above: the catch removes the container it created.
        signal?.throwIfAborted();
        await container.start();
        return hostPort;
      } catch (err) {
        await container.remove({ v: true }).catch(() => { });
        if (!isPortConflictError(err) || attempt >= 2) throw err;
        log.warn('Port conflict on start, retrying', { hostPort, attempt: attempt + 1 });
      }
    }
    throw new Error('Failed to start container after 3 port allocation attempts');
  }

  /**
   * Waits until the app answers HTTP on its host port, or fails fast if the
   * container exits. On failure the
   * error carries the container's last log lines so the deploy log shows why.
   */
  async waitUntilReady(containerName: string, hostPort: number, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    const container = this.docker.getContainer(containerName);
    // The port inside the container the app must listen on: the one we published (hostPort is our side of
    // the mapping). Not ExposedPorts, which also lists the base image's own, e.g. WordPress's 80 next to 8080.
    let appPort: string | undefined;
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      const info = await container.inspect();
      appPort ??= Object.keys(info.HostConfig?.PortBindings ?? {})[0]?.split('/')[0];
      // With restart-unless-stopped a crashing app looks "running" between
      // restarts; any restart during startup means it crashed.
      if (!info.State.Running || info.State.Restarting || info.RestartCount > 0) {
        throw new Error(
          `The app exited during startup (exit code ${info.State.ExitCode}).\n${await this.tailLogs(containerName)}`,
        );
      }
      if (await answersHttp(hostPort)) return;
      await sleep(500, signal);
    }
    throw new Error(
      `The app did not start listening${appPort ? ` on 0.0.0.0:${appPort}` : ''} within ${Math.round(timeoutMs / 1000)}s.\n${await this.tailLogs(containerName)}`,
    );
  }

  /**
   * Removes the project's live container, if it has one. Call after traffic has
   * been switched away from it. It gets a short grace period, longer than the
   * proxy's route cache (PROXY_CACHE_TTL_MS), for requests already in flight,
   * then a normal `docker stop` (SIGTERM, then SIGKILL after 10s).
   */
  async retireLiveContainer(slug: string, graceMs = 5_000): Promise<void> {
    const liveName = liveContainerName(slug);
    assertNotPlatformResource(liveName);
    const exists = await this.docker.getContainer(liveName).inspect().then(() => true, () => false);
    if (exists) {
      await new Promise((r) => setTimeout(r, graceMs));
      await this.stopAndRemoveContainer(liveName);
    }
  }

  /**
   * Retires the project's previous live container and gives the candidate the
   * canonical name. Call after traffic has been switched to the candidate.
   */
  async promoteContainer(slug: string, candidateName: string, graceMs = 5_000): Promise<void> {
    await this.retireLiveContainer(slug, graceMs);
    await this.docker.getContainer(candidateName).rename({ name: liveContainerName(slug) });
  }

  /** Last lines of a container's output, for failure messages. */
  private async tailLogs(containerName: string, lines = 30): Promise<string> {
    try {
      const buf = await this.docker.getContainer(containerName).logs({ stdout: true, stderr: true, tail: lines });
      return demuxLogs(buf as unknown as Buffer).trim() || '(no output)';
    } catch {
      return '(logs unavailable)';
    }
  }

  /**
   * Tags a built image for a specific deployment so it can be re-run later
   * (rollback) after `:latest` has moved on. Returns the tag.
   */
  async tagForDeployment(imageName: string, slug: string, deploymentId: string): Promise<string> {
    const tag = `d-${deploymentId}`;
    await this.docker.getImage(imageName).tag({ repo: `dropdeploy/${slug}`, tag });
    return `dropdeploy/${slug}:${tag}`;
  }

  /** Gives an existing container its project type's CPU cap in place, without a restart. */
  async applyCpuCap(containerName: string, projectType: string): Promise<void> {
    assertNotPlatformResource(containerName);
    await this.docker.getContainer(containerName).update({ NanoCpus: nanoCpus(projectType) });
  }

  /** An image's size in bytes, its base image's layers included. */
  async imageSize(imageName: string): Promise<number> {
    return (await this.docker.getImage(imageName).inspect()).Size;
  }

  /** Creates {@link TENANT_NETWORK} on first use. */
  private async ensureTenantNetwork(): Promise<void> {
    try {
      await this.docker.getNetwork(TENANT_NETWORK).inspect();
      return;
    } catch {
      // Not created yet.
    }
    try {
      await this.docker.createNetwork({
        Name: TENANT_NETWORK,
        Driver: 'bridge',
        Options: { 'com.docker.network.bridge.enable_icc': 'false' },
      });
    } catch (err) {
      // Another worker created it between our inspect and create.
      if (!String(err).includes('already exists')) throw err;
    }
  }

  /**
   * Appends the platform's exclusions to .dockerignore:
   *  - `.env*`, so secret files never reach an image layer;
   *  - `.git`, so a repo's history (and anything ever committed to it) is not
   *    copied into the image — for static sites that would mean serving it.
   *  - the generated `Dockerfile` and this file, which the daemon still gets
   *    but the image never needs, so they do not change the `COPY . .` layer.
   *
   * Always appended, never skipped when already present: later lines win in
   * .dockerignore, so a repo line such as `!.env*` must not come after ours.
   * The clone is reset and cleaned before every build, so this cannot pile up.
   * For the same reason `keep` (files the platform wrote that the image needs)
   * is re-included last, after any repo rule that would exclude it.
   */
  private async writeDockerignore(contextPath: string, keep: string[] = []): Promise<void> {
    const ignorePath = path.join(contextPath, '.dockerignore');
    const platformRules = '\n# Entrify: keep secrets and git history out of the image\n.env*\n.git\nDockerfile\n.dockerignore\n' + keep.map((file) => `!${file}\n`).join('');
    const existing = await readRepoFile(ignorePath);
    await writeRepoFile(ignorePath, existing === null ? platformRules.trimStart() : existing + platformRules);
  }

  /**
   * Find an available host port in range 8000–9999 by probing with a TCP server.
   * Uses a sequential scan from a random offset so concurrent workers diverge quickly.
   */
  async findAvailablePort(excludePorts: number[] = []): Promise<number> {
    const base = 4000;
    const range = 6000;
    const excluded = new Set(excludePorts);
    const start = Math.floor(Math.random() * range);
    for (let i = 0; i < range; i++) {
      const port = base + ((start + i) % range);
      if (!excluded.has(port) && await this.isPortAvailable(port)) return port;
    }
    throw new Error('No available port found in range 4000–9999');
  }

  /**
   * Returns key container details for a given container name, or null if not found.
   * Any other Docker error is thrown.
   */
  async getContainerInfo(containerName: string): Promise<{
    id: string;
    status: string;
    running: boolean;
    startedAt: string;
    image: string;
    ports: { hostPort: number; containerPort: number }[];
    cpuLimit: number;
    memoryLimitBytes: number;
    restartCount: number;
  } | null> {
    try {
      const container = this.docker.getContainer(containerName);
      const info = await container.inspect();
      const portBindings = info.HostConfig?.PortBindings ?? {};
      const ports = Object.entries(portBindings).flatMap(([containerPort, bindings]) => {
        const cp = parseInt(containerPort.split('/')[0], 10);
        const list = Array.isArray(bindings) ? bindings as { HostPort: string }[] : [];
        return list.map((b) => ({
          hostPort: parseInt(b.HostPort, 10),
          containerPort: cp,
        }));
      });
      return {
        id: info.Id.slice(0, 12),
        status: info.State.Status,
        running: info.State.Running,
        startedAt: info.State.StartedAt,
        image: info.Config?.Image ?? info.Image,
        ports,
        cpuLimit: info.HostConfig?.CpuShares ?? 0,
        memoryLimitBytes: info.HostConfig?.Memory ?? 0,
        restartCount: info.RestartCount ?? 0,
      };
    } catch (err) {
      // Only a missing container is "no container"; a down daemon must surface.
      if (isMissingOrUnchanged(err)) return null;
      throw err;
    }
  }

  /** Last `tail` lines of a container's output, timestamped; null if it does not exist. */
  async getContainerLogs(containerName: string, tail: number): Promise<string | null> {
    try {
      const raw = await this.docker.getContainer(containerName)
        .logs({ stdout: true, stderr: true, tail, timestamps: true, follow: false });
      return demuxLogs(raw);
    } catch (err) {
      if ((err as { statusCode?: number }).statusCode === 404) return null;
      throw err;
    }
  }

  /** Totals of `docker system df`; the per-object detail it also returns is dropped. */
  async getDiskUsage(): Promise<DiskUsage> {
    return diskUsageFromDf(await this.docker.df());
  }

  /** Where the daemon keeps images, containers and volumes (`DockerRootDir` of `docker info`). */
  async getRootDir(): Promise<string> {
    return (await this.docker.info()).DockerRootDir;
  }

  /**
   * Disk use of every site our naming scheme can name, by slug, unsorted.
   * Dialled directly: API 1.52+ lists the objects only with `verbose`, and
   * dockerode's df() drops its options.
   */
  async getSiteDiskUsage(): Promise<SiteDiskUsage[]> {
    const [df, statics] = await Promise.all([
      new Promise<RawDiskUsage>((resolve, reject) => {
        this.docker.modem.dial(
          { path: '/system/df?', method: 'GET', options: { verbose: true }, statusCodes: { 200: true, 500: 'server error' } },
          (err, data) => (err ? reject(err) : resolve(data as RawDiskUsage)),
        );
      }),
      // Well inside the 5s the System page waits, and run alongside the df call.
      folderSizes(getConfig().STATIC_SERVE_DIR, SITE_FOLDER, { maxEntries: 100_000, timeoutMs: 3_000 }),
    ]);
    if (!statics.complete) log.warn('Static folder sizes stopped early; they are a lower bound');
    return siteDiskUsageFromDf(df, statics.sizes);
  }

  /** One stats sample of a container; null if it is missing or stopped. */
  async getContainerStats(containerName: string): Promise<ContainerUsage | null> {
    try {
      const stats = await this.docker.getContainer(containerName).stats({ stream: false });
      return containerUsageFromStats(stats as unknown as RawContainerStats);
    } catch {
      return null;
    }
  }

  /**
   * Stops a running container by name without removing it.
   */
  async stopContainer(containerName: string): Promise<void> {
    assertNotPlatformResource(containerName);
    try {
      const container = this.docker.getContainer(containerName);
      const info = await container.inspect();
      // A crash-looping container is Restarting, not Running; stop it too, or
      // its restart policy brings it back while the project reads as stopped.
      if (info.State.Running || info.State.Restarting) await container.stop();
    } catch (err) {
      // Missing (404) or already stopped (304) is fine. Anything else must reach
      // the caller, which records the stop only when it really happened.
      if (!isMissingOrUnchanged(err)) throw err;
    }
  }

  /**
   * Restarts a container by name.
   */
  async restartContainer(containerName: string): Promise<void> {
    assertNotPlatformResource(containerName);
    try {
      const container = this.docker.getContainer(containerName);
      await container.restart();
    } catch (err) {
      if (!isMissingOrUnchanged(err)) throw err;
    }
  }

  /**
   * Stops and removes a container by name. Silently ignores missing containers.
   */
  async stopAndRemoveContainer(containerName: string): Promise<void> {
    assertNotPlatformResource(containerName);
    try {
      const container = this.docker.getContainer(containerName);
      const info = await container.inspect();
      if (info.State.Running) await container.stop();
      await container.remove({ v: true });
    } catch {
      // Container doesn't exist or already removed — fine
    }
  }

  /**
   * Extracts /usr/share/nginx/html from a built image into destPath on the host filesystem.
   * Creates a throwaway container (never started), copies the archive, then removes it.
   */
  async extractStaticFiles(imageName: string, destPath: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    await fs.promises.mkdir(destPath, { recursive: true });
    const container = await this.docker.createContainer({ Image: imageName });
    try {
      signal?.throwIfAborted();
      const archiveStream = await container.getArchive({ path: '/usr/share/nginx/html' });
      await new Promise<void>((resolve, reject) => {
        const extract = tarStream.extract();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        extract.on('entry', (header: any, stream: any, next: () => void) => {
          const entryName = header.name.replace(/^html\/?/, '');
          if (!entryName) { stream.resume(); stream.on('end', next); return; }
          const destFile = path.join(destPath, entryName);
          if (header.type === 'directory') {
            fs.promises.mkdir(destFile, { recursive: true })
              .then(() => { stream.resume(); stream.on('end', next); })
              .catch(reject);
          } else {
            fs.promises.mkdir(path.dirname(destFile), { recursive: true })
              .then(() => {
                const w = fs.createWriteStream(destFile);
                w.on('error', reject);
                w.on('finish', next);
                stream.pipe(w);
              })
              .catch(reject);
          }
        });
        extract.on('finish', resolve);
        extract.on('error', reject);
        (archiveStream as NodeJS.ReadableStream).pipe(extract);
      });
      // ponytail: the copy itself runs to its end; an abort during it still publishes nothing. Pass the signal to getArchive if copies get long.
      signal?.throwIfAborted();
    } finally {
      await container.remove().catch(() => {});
    }
  }

  /**
   * Removes a project's superseded images — the ones a rebuild left untagged
   * when `dropdeploy/<slug>:latest` moved to the new build. Each redeploy
   * otherwise leaves a full image behind until the disk fills.
   *
   * Non-forced: an image a container still runs is kept.
   */
  async removeSupersededImages(slug: string): Promise<void> {
    await this.removeImagesLabelled(slug, { danglingOnly: true });
  }

  /**
   * Removes every image built for the project, the rollback images still
   * tagged `dropdeploy/<slug>:d-<id>` included. For a project delete, after
   * its container is gone.
   */
  async removeProjectImages(slug: string): Promise<void> {
    await this.removeImagesLabelled(slug, { danglingOnly: false });
  }

  /** Images carrying the project's slug label; any other project's never match. */
  private async removeImagesLabelled(slug: string, { danglingOnly }: { danglingOnly: boolean }): Promise<void> {
    let images: Docker.ImageInfo[];
    try {
      images = await this.docker.listImages({
        filters: { label: [`${SLUG_LABEL}=${slug}`], ...(danglingOnly && { dangling: ['true'] }) },
      });
    } catch (err) {
      log.warn('Failed to list project images', { slug, danglingOnly, error: String(err) });
      return;
    }
    for (const image of images) {
      // Forced on delete: a tagged image is otherwise refused while a stopped container still references it.
      await this.docker.getImage(image.Id).remove({ force: !danglingOnly }).catch((err: unknown) => {
        if (!isMissingOrUnchanged(err)) log.warn('Failed to remove project image', { slug, imageId: image.Id, error: String(err) });
      });
    }
  }

  /** Containers started from project images, which inherit the image's slug label. */
  async listLabelledContainers(): Promise<LabelledContainer[]> {
    const containers = await this.docker.listContainers({ all: true, filters: { label: [SLUG_LABEL] } });
    return containers.map((c) => ({
      name: (c.Names[0] ?? '').replace(/^\//, ''),
      slug: c.Labels?.[SLUG_LABEL] ?? '',
      state: c.State,
    }));
  }

  /** Untagged project images: what {@link removeSupersededImages} would remove. */
  async listDanglingProjectImages(): Promise<DanglingImage[]> {
    const images = await this.docker.listImages({ filters: { label: [SLUG_LABEL], dangling: ['true'] } });
    return images.map((i) => ({
      id: i.Id,
      slug: i.Labels?.[SLUG_LABEL] ?? '',
      sizeBytes: i.Size,
      createdAt: new Date(i.Created * 1000).toISOString(),
    }));
  }

  /** Deletes a project's persistent data volume. Call only after its container is gone. */
  async removeDataVolume(slug: string): Promise<void> {
    await this.docker.getVolume(dataVolumeName(slug)).remove().catch((err: unknown) => {
      const msg = String(err);
      if (!msg.includes('404') && !msg.includes('no such volume')) {
        log.warn('Failed to remove data volume', { slug, error: msg });
      }
    });
  }

  /**
   * Removes a Docker image by name. Silently ignores missing images.
   */
  async removeImage(imageName: string): Promise<void> {
    try {
      await this.docker.getImage(imageName).remove({ force: true });
    } catch (err) {
      const msg = String(err);
      if (!msg.includes('No such image') && !msg.includes('404')) {
        log.warn('Failed to remove image', { imageName, error: msg });
      }
    }
  }

  private isPortAvailable(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.once('listening', () => server.close(() => resolve(true)));
      server.listen(port, '127.0.0.1');
    });
  }

}

export const dockerService = new DockerService();
