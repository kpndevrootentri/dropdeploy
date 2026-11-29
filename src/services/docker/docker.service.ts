/**
 * Docker service: build images from project context and run containers (PRD §5.4).
 */

import Docker from 'dockerode';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as path from 'path';
import * as tarStream from 'tar-stream';
import type { Project } from '@prisma/client';
import { getConfig } from '@/lib/config';
import { createLogger } from '@/lib/logger';
import { assertNotPlatformResource } from '@/lib/docker-ops';
import { demuxLogs } from '@/lib/container-logs';
import { diskUsageFromDf, type DiskUsage } from '@/lib/disk-usage';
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
} from './dockerfile.templates';
import { findDjangoEntry } from './django-entry';
import { patchNextConfig } from './nextjs-config-patcher';
import { redact } from '@/services/deployment/failure-reason';
import { readRepoFile, writeRepoFile } from '@/lib/repo-fs';
import { formatBytes } from '@/lib/utils';
import { REPO_DOCKERFILE_LABEL, REPO_IMAGE_MAX_BYTES, REPO_IMAGE_USER, checkImage, exposedPort } from './repo-dockerfile';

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

const CONTAINER_RESOURCES: Record<string, { memory: number; cpuShares: number }> = {
  STATIC: { memory: 128 * 1024 * 1024, cpuShares: 256 },
  NODEJS: { memory: 512 * 1024 * 1024, cpuShares: 1024 },
  NEXTJS: { memory: 1024 * 1024 * 1024, cpuShares: 1024 },
  DJANGO: { memory: 512 * 1024 * 1024, cpuShares: 512 },
  REACT: { memory: 128 * 1024 * 1024, cpuShares: 256 },
  FASTAPI: { memory: 512 * 1024 * 1024, cpuShares: 512 },
  FLASK: { memory: 256 * 1024 * 1024, cpuShares: 512 },
  VUE: { memory: 128 * 1024 * 1024, cpuShares: 256 },
  SVELTE: { memory: 128 * 1024 * 1024, cpuShares: 256 },
  WORDPRESS: { memory: 256 * 1024 * 1024, cpuShares: 512 },
};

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
  `dropdeploy-${slug}-next-${deploymentId.slice(-8).toLowerCase()}`;

/**
 * Whether the app on 127.0.0.1:port answers HTTP — any status counts, a 500
 * included: the app is up and handling requests. A bare TCP connect is not
 * enough, because Docker's port proxy accepts connections on the host port
 * before the app inside is listening, then drops them.
 */
function answersHttp(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: '/', method: 'GET', timeout: 2000 },
      (res) => {
        res.resume();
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

export interface DockerServiceConfig {
  socketPath?: string;
  memoryLimitBytes?: number;
  cpuShares?: number;
}

export class DockerService {
  private docker: Docker;
  private memoryLimitBytes: number;
  private cpuShares: number;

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
   */
  getDockerfileForProject(project: Project, buildArgKeys: string[] = [], django: DjangoEntry | null = null): string {
    if (project.type === 'DJANGO' && django) return djangoDockerfile(django);
    let key: keyof typeof DOCKERFILE_TEMPLATES =
      project.type in DOCKERFILE_TEMPLATES ? project.type as keyof typeof DOCKERFILE_TEMPLATES : 'STATIC';
    if (project.type === 'NEXTJS' && project.useStaticHosting) {
      key = 'NEXTJS_STATIC';
    }
    return injectBuildArgs(DOCKERFILE_TEMPLATES[key], buildArgKeys);
  }

  /**
   * Writes Dockerfile to context path, then builds image using dockerode.
   * Context path must contain cloned repo files.
   * buildArgs are passed as Docker build args (used for NEXT_PUBLIC_* vars).
   * With `useRepo` the repository's own Dockerfile is built as it is (the
   * caller has scanned it and checked its base images), and the image is
   * labelled so startContainer applies the repo-image rules.
   */
  async buildImage(
    project: Project,
    contextPath: string,
    {
      buildArgs = {},
      secretValues = [],
      onLog,
      signal,
      useRepo = false,
    }: {
      buildArgs?: Record<string, string>;
      secretValues?: string[];
      onLog?: (line: string) => void;
      signal?: AbortSignal;
      useRepo?: boolean;
    } = {},
  ): Promise<string> {
    const imageName = `dropdeploy/${project.slug}:latest`;
    const django = !useRepo && project.type === 'DJANGO' ? await findDjangoEntry(contextPath, onLog) : null;
    if (!useRepo) {
      if (project.type === 'DJANGO' && !django) {
        log.warn('No Django settings module found; using runserver', { slug: project.slug });
        onLog?.('Could not find the settings module: manage.py needs os.environ.setdefault("DJANGO_SETTINGS_MODULE", "<package>.settings"), without assigning the variable elsewhere or changing sys.path, and that module must sit under the repository root. The site runs on manage.py runserver instead of gunicorn.\n');
      }
      const dockerfile = this.getDockerfileForProject(project, Object.keys(buildArgs), django);
      await writeRepoFile(path.join(contextPath, 'Dockerfile'), dockerfile);
      if (project.type === 'WORDPRESS') {
        await writeRepoFile(path.join(contextPath, WORDPRESS_CONFIG_FILE), WORDPRESS_CONFIG);
      }
      if (django) {
        await writeRepoFile(path.join(contextPath, DJANGO_SETTINGS_FILE), DJANGO_SETTINGS);
        await writeRepoFile(path.join(contextPath, DJANGO_WSGI_FILE), DJANGO_WSGI);
      }
    }

    // Write .dockerignore to keep .env files and .git out of the image.
    // dockerode packs the context itself, so a repo that ignores its own Dockerfile would send none.
    await this.writeDockerignore(contextPath, useRepo ? ['Dockerfile'] : django ? [DJANGO_SETTINGS_FILE, DJANGO_WSGI_FILE] : []);

    // Patch Next.js config to skip lint/type errors during build;
    // also inject output: 'export' for static builds so the out/ dir is generated
    if (!useRepo && project.type === 'NEXTJS') {
      await patchNextConfig(contextPath, { addStaticExport: project.useStaticHosting });
    }

    log.info('Building image', { imageName });
    const { BUILD_MEMORY_MB, BUILD_CPUS } = getConfig();
    const buildMemory = BUILD_MEMORY_MB * 1024 * 1024;
    const stream = await this.docker.buildImage(
      { context: contextPath, src: ['.'] },
      {
        t: imageName,
        // Lets removeSupersededImages find this project's images once a
        // rebuild has moved the tag off them.
        // Build-option labels are applied after the Dockerfile's own LABEL lines, so a repo cannot unset these.
        labels: { [SLUG_LABEL]: project.slug, ...(useRepo && { [REPO_DOCKERFILE_LABEL]: 'repo' }) },
        // Always from the registry: a repo FROM or COPY --from must not reach another project's local image.
        ...(useRepo && { pull: true }),
        ...(Object.keys(buildArgs).length > 0 ? { buildargs: buildArgs } : {}),
        // Bound each RUN step. memswap equal to memory means no swap on top.
        memory: buildMemory,
        memswap: buildMemory,
        cpuperiod: 100_000,
        cpuquota: Math.round(BUILD_CPUS * 100_000),
        // Aborting closes the connection, which makes the daemon cancel the build.
        abortSignal: signal,
      } as Record<string, unknown>,
    );

    // The same redaction as the failure reason, so a value hidden there is hidden here too.
    const scrub = (text: string): string => redact(text, secretValues);

    // Collect build output for diagnostics
    const buildLog: string[] = [];
    await new Promise<void>((resolve, reject) => {
      this.docker.modem.followProgress(
        stream,
        (err: Error | null, output: Array<{ stream?: string; error?: string; errorDetail?: { message?: string } }>) => {
          if (err) {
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
        (event: { stream?: string; error?: string }) => {
          if (event.stream) {
            const now = new Date();
            const ts = `[${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}:${now.getSeconds().toString().padStart(2, '0')}.${now.getMilliseconds().toString().padStart(3, '0')}]`;
            const formatted = `${ts} ${scrub(event.stream)}`;
            buildLog.push(formatted);
            onLog?.(formatted);
          }
        }
      );
    });

    // Verify the image exists (Docker build can "succeed" from stream perspective but fail to produce an image).
    let size: number;
    try {
      ({ Size: size } = await this.docker.getImage(imageName).inspect());
    } catch {
      throw new Error(
        'Docker build did not produce an image. For Node.js: ensure package.json has a "start" script (e.g. "node index.js"). Check your repo and try again.'
      );
    }
    if (useRepo && size > REPO_IMAGE_MAX_BYTES) {
      await this.removeImage(imageName);
      throw new Error(`The image is ${formatBytes(size)}, over the ${formatBytes(REPO_IMAGE_MAX_BYTES)} limit for images built from your Dockerfile.`);
    }

    return imageName;
  }

  /**
   * Pulls the base images of a repository's Dockerfile (see baseImages) and
   * refuses one with ONBUILD triggers, which would run inside the build. They
   * are pinned by digest, so the build's own pull gets these same images, and
   * each must pass checkImage before the daemon contacts its registry. The
   * daemon must use the graphdriver image store, checked first.
   */
  async checkBaseImages(images: string[], signal?: AbortSignal): Promise<void> {
    // Docker's containerd image store also downloads layers from URLs an image lists; on Linux the graphdriver store takes them only from the registry.
    const { DriverStatus } = await this.docker.info();
    if ((DriverStatus as string[][] | undefined)?.some(([key, value]) => key === 'driver-type' && value.startsWith('io.containerd.snapshotter'))) {
      throw new Error("Entrify cannot build from your repository's Dockerfile on this server yet (its Docker uses the containerd image store). Ask an admin.");
    }
    for (const image of new Set(images)) {
      checkImage(image);
      // The daemon ignores a tag written next to the digest, so look the image up without it.
      const ref = image.replace(/:\w[\w.-]*(?=@)/, '');
      try {
        const stream = await this.docker.pull(ref, { abortSignal: signal });
        await new Promise<void>((resolve, reject) => {
          this.docker.modem.followProgress(stream, (err: Error | null, output: Array<{ error?: string }>) => {
            const failed = err?.message ?? output?.find((o) => o.error)?.error;
            if (failed) reject(new Error(failed));
            else resolve();
          });
        });
      } catch (err) {
        throw new Error(`Could not pull the base image ${image}: ${err instanceof Error ? err.message : String(err)}`);
      }
      const { Config } = await this.docker.getImage(ref).inspect();
      if (Config?.OnBuild?.length) {
        throw new Error(`The base image ${image} has ONBUILD instructions, which Entrify does not allow. Use an image without them.`);
      }
    }
  }

  /** Whether the image was built from a repository's own Dockerfile; false when it is gone. */
  async isRepoImage(imageName: string): Promise<boolean> {
    const image = await this.docker.getImage(imageName).inspect().catch(() => null);
    return image?.Config?.Labels?.[REPO_DOCKERFILE_LABEL] === 'repo';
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
  }): Promise<number> {
    const { imageName, projectType, slug, containerName, envVars = {}, excludePorts = [] } = opts;
    let image: Docker.ImageInspectInfo;
    try {
      image = await this.docker.getImage(imageName).inspect();
    } catch {
      throw new Error(
        `Image ${imageName} was not found. The Docker build likely failed. For Node.js: ensure package.json has a "start" script (e.g. "node index.js") and that the repo builds. Check deployment logs.`
      );
    }
    // Keyed off the image, not the project, so a rollback keeps the rules its image was built under.
    const repo = image.Config?.Labels?.[REPO_DOCKERFILE_LABEL] === 'repo';
    const containerPort = repo
      ? exposedPort(image.Config?.ExposedPorts)
      : CONTAINER_PORTS[projectType as DockerfileProjectType] ?? 3000;

    // A leftover under this exact name (e.g. a candidate from a crashed
    // deploy) is replaced. Never the live container, which has another name.
    await this.stopAndRemoveContainer(containerName);

    await this.ensureTenantNetwork();

    // Convert env vars to Docker format: ["KEY=value", ...]. A repo image is told the port it EXPOSEs.
    const envArray = Object.entries({
      ...envVars,
      DROPDEPLOY_DATA_DIR: DATA_MOUNT,
      ...(repo && { PORT: String(containerPort) }),
    }).map(([key, value]) => `${key}=${value}`);

    const defaults = { memory: this.memoryLimitBytes, cpuShares: this.cpuShares };
    const resources = repo ? defaults : CONTAINER_RESOURCES[projectType] ?? defaults;

    const tried = new Set<number>(excludePorts);
    for (let attempt = 0; attempt < 3; attempt++) {
      const hostPort = await this.findAvailablePort([...tried]);
      tried.add(hostPort);

      const container = await this.docker.createContainer({
        Image: imageName,
        name: containerName,
        // Numeric, so it overrides the image's USER even when that names root.
        ...(repo && { User: REPO_IMAGE_USER }),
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
  async waitUntilReady(containerName: string, hostPort: number, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    const container = this.docker.getContainer(containerName);
    while (Date.now() < deadline) {
      const info = await container.inspect();
      // With restart-unless-stopped a crashing app looks "running" between
      // restarts; any restart during startup means it crashed.
      if (!info.State.Running || info.State.Restarting || info.RestartCount > 0) {
        throw new Error(
          `The app exited during startup (exit code ${info.State.ExitCode}).\n${await this.tailLogs(containerName)}`,
        );
      }
      if (await answersHttp(hostPort)) return;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(
      `The app did not start listening within ${Math.round(timeoutMs / 1000)}s.\n${await this.tailLogs(containerName)}`,
    );
  }

  /**
   * Retires the project's previous live container and gives the candidate the
   * canonical name. Call after traffic has been switched to the candidate.
   * The old container gets a short grace period for requests already in
   * flight, then a normal `docker stop` (SIGTERM, then SIGKILL after 10s).
   */
  async promoteContainer(slug: string, candidateName: string, graceMs = 5_000): Promise<void> {
    const liveName = liveContainerName(slug);
    assertNotPlatformResource(liveName);
    const old = this.docker.getContainer(liveName);
    const exists = await old.inspect().then(() => true, () => false);
    if (exists) {
      await new Promise((r) => setTimeout(r, graceMs));
      await this.stopAndRemoveContainer(liveName);
    }
    await this.docker.getContainer(candidateName).rename({ name: liveName });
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
   *
   * Always appended, never skipped when already present: later lines win in
   * .dockerignore, so a repo line such as `!.env*` must not come after ours.
   * The clone is reset and cleaned before every build, so this cannot pile up.
   * For the same reason `keep` (files the platform wrote that the image needs)
   * is re-included last, after any repo rule that would exclude it.
   */
  private async writeDockerignore(contextPath: string, keep: string[] = []): Promise<void> {
    const ignorePath = path.join(contextPath, '.dockerignore');
    const platformRules = '\n# Entrify: keep secrets and git history out of the image\n.env*\n.git\n' + keep.map((file) => `!${file}\n`).join('');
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
  async extractStaticFiles(imageName: string, destPath: string): Promise<void> {
    await fs.promises.mkdir(destPath, { recursive: true });
    const container = await this.docker.createContainer({ Image: imageName });
    try {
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
    let images: Docker.ImageInfo[];
    try {
      images = await this.docker.listImages({
        filters: { label: [`${SLUG_LABEL}=${slug}`], dangling: ['true'] },
      });
    } catch (err) {
      log.warn('Failed to list superseded images', { slug, error: String(err) });
      return;
    }
    for (const image of images) {
      await this.docker.getImage(image.Id).remove().catch((err: unknown) => {
        log.warn('Failed to remove superseded image', { slug, imageId: image.Id, error: String(err) });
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
