jest.mock('@/lib/prisma', () => ({
  prisma: { deployment: { findMany: jest.fn(async () => []) }, project: { updateMany: jest.fn(async () => ({ count: 0 })) } },
}));
const mockLogError = jest.fn();
jest.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: (...args: unknown[]) => mockLogError(...args) }),
}));

process.env.NEXT_PUBLIC_APP_URL = 'https://dash.test/';

/* eslint-disable @typescript-eslint/no-require-imports */
const { ContainerHealthService } = require('@/services/health/container-health.service');
const { NotificationService } = require('@/services/notification');
const { DeploymentRepository } = require('@/repositories/deployment.repository');
const { ProjectRepository } = require('@/repositories/project.repository');
const { answersHttp } = require('@/services/docker/docker.service');
const { prisma } = require('@/lib/prisma');
/* eslint-enable @typescript-eslint/no-require-imports */
import * as http from 'http';
import type { AddressInfo } from 'net';
import type { OutgoingEmail } from '@/services/email';
import type { NotificationJob } from '@/lib/queue';

const T0 = new Date('2026-11-27T10:00:00Z');
const UPDATED = new Date('2026-11-01T00:00:00Z');
const MIN = 60_000;
const RUNNING = { status: 'running', running: true, ports: [{ hostPort: 4001, containerPort: 3000 }] };
const NO_ANSWER = 'The app is running but did not answer within 10 s.';

type HealthRow = { containerPort: number; project: Record<string, unknown> & { id: string; user: Record<string, unknown> } };

function row(id = 'p1', over: Record<string, unknown> = {}): HealthRow {
  return {
    containerPort: 4001,
    project: {
      id, name: `Site ${id}`, slug: `site-${id}`, stoppedAt: null, unhealthySince: null, healthReason: null, healthAlertedAt: null,
      updatedAt: UPDATED, user: { email: `${id}@entri.me`, suspendedAt: null }, ...over,
    },
  };
}

/** The repositories write back into `rows`, so each sweep reads what the last one wrote. */
function setup(rows: HealthRow[], { info = RUNNING as object | null, answers = true } = {}) {
  let clock = T0;
  const projects = {
    setHealth: jest.fn(async (id: string, data: object) => { Object.assign(rows.find((r) => r.project.id === id)!.project, data); }),
    // As the real one: clears only the incident that began at `since`.
    clearHealth: jest.fn(async (id: string, since: Date) => {
      const project = rows.find((r) => r.project.id === id)!.project;
      if ((project.unhealthySince as Date | null)?.getTime() !== since.getTime()) return false;
      Object.assign(project, { unhealthySince: null, healthReason: null });
      return true;
    }),
  };
  // A copy, as from the database: a write made during a sweep does not show in what it already read.
  const deployments = { findLiveContainers: jest.fn(async () => structuredClone(rows)) };
  const docker = { getContainerInfo: jest.fn<Promise<object | null>, [string]>(async () => info) };
  const probe = jest.fn(async () => answers);
  const email = { send: jest.fn<Promise<boolean>, [OutgoingEmail]>(async () => true) };
  // The real notification rules, with one hook that wants both site events and a fake queue.
  const queue = { add: jest.fn<Promise<void>, [NotificationJob]>(async () => undefined) };
  const hooks = { listByProject: jest.fn(async () => [{ id: 'h1', events: ['site.down', 'site.recovered'] }]) };
  const notifications = new NotificationService(hooks, {}, {}, {}, queue);
  const service = new ContainerHealthService(deployments, projects, docker, probe, email, () => clock, notifications);
  const sweeps = async (n: number) => {
    for (let i = 0; i < n; i++) {
      await service.sweep();
      await new Promise((resolve) => setImmediate(resolve)); // the hook sends are not awaited by the sweep
      clock = new Date(clock.getTime() + MIN);
    }
  };
  const advance = (ms: number) => { clock = new Date(clock.getTime() + ms); };
  const sent = () => queue.add.mock.calls.map(([job]) => job.event);
  return { service, projects, deployments, docker, probe, email, queue, sent, sweeps, advance };
}

beforeEach(() => mockLogError.mockClear());

describe('ContainerHealthService.sweep', () => {
  it('leaves a running container that answers alone', async () => {
    const { projects, probe, email, docker, sweeps } = setup([row()]);
    await sweeps(3);
    expect(docker.getContainerInfo).toHaveBeenCalledWith('dropdeploy-site-p1');
    expect(probe).toHaveBeenCalledWith(4001, 10_000);
    expect(projects.setHealth).not.toHaveBeenCalled();
    expect(email.send).not.toHaveBeenCalled();
  });

  it('marks a site down on its 3rd failed check in a row and emails the owner once', async () => {
    const { projects, email, sweeps } = setup([row()], { answers: false });
    await sweeps(2);
    expect(projects.setHealth).not.toHaveBeenCalled();
    await sweeps(3);
    expect(projects.setHealth).toHaveBeenCalledTimes(1);
    expect(projects.setHealth).toHaveBeenCalledWith('p1', {
      unhealthySince: T0, healthReason: NO_ANSWER, healthAlertedAt: new Date(T0.getTime() + 2 * MIN), updatedAt: UPDATED,
    });
    expect(email.send).toHaveBeenCalledTimes(1);
    const sent = email.send.mock.calls[0][0];
    expect(sent).toMatchObject({ to: 'p1@entri.me', kind: 'health', subject: 'Your site site-p1.app.test is down' });
    expect(sent.text).toContain('https://dash.test/projects/p1');
    expect(sent.text).toContain(NO_ANSWER);
  });

  it('clears Down on the first answer, and emails a second incident only after 24 h', async () => {
    const rows = [row()];
    const { projects, probe, email, sweeps, advance } = setup(rows, { answers: false });
    await sweeps(3);
    probe.mockResolvedValue(true);
    await sweeps(1);
    expect(rows[0].project).toMatchObject({ unhealthySince: null, healthReason: null });
    expect(projects.clearHealth).toHaveBeenLastCalledWith('p1', T0, UPDATED);

    probe.mockResolvedValue(false);
    await sweeps(3);
    expect(rows[0].project.unhealthySince).not.toBeNull();
    expect(email.send).toHaveBeenCalledTimes(1);

    probe.mockResolvedValue(true);
    await sweeps(1);
    advance(24 * 60 * MIN);
    probe.mockResolvedValue(false);
    await sweeps(3);
    expect(email.send).toHaveBeenCalledTimes(2);
  });

  it('sends site.down to hooks once per incident and site.recovered when it answers, only for an alerted incident', async () => {
    const rows = [row()];
    const { email, queue, sent, probe, sweeps } = setup(rows, { answers: false });
    // A queue that never answers must hold up neither the sweep nor the email.
    queue.add.mockReturnValue(new Promise(() => {}));
    await sweeps(5);
    expect(email.send).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual(['site.down']);
    expect(queue.add.mock.calls[0][0].payload).toMatchObject({
      project: { id: 'p1', name: 'Site p1', slug: 'site-p1' }, site: { downSince: T0, reason: NO_ANSWER },
    });

    probe.mockResolvedValue(true);
    await sweeps(2);
    expect(sent()).toEqual(['site.down', 'site.recovered']);
    expect(queue.add.mock.calls[1][0].payload).toMatchObject({ site: { downSince: T0, downForSeconds: 5 * 60 } });

    // A second incident inside the email's 24 h cooldown is not alerted, so neither event goes out.
    probe.mockResolvedValue(false);
    await sweeps(3);
    probe.mockResolvedValue(true);
    await sweeps(1);
    expect(rows[0].project.unhealthySince).toBeNull();
    expect(sent()).toEqual(['site.down', 'site.recovered']);
  });

  it('sends no site.recovered of its own after a redeploy has ended the incident', async () => {
    const rows = [row()];
    const { probe, sent, sweeps } = setup(rows, { answers: false });
    await sweeps(3);
    expect(sent()).toEqual(['site.down']);
    // activate() cleared Down, and the deploy sent site.recovered itself.
    Object.assign(rows[0].project, { unhealthySince: null, healthReason: null });
    probe.mockResolvedValue(true);
    await sweeps(2);
    expect(sent()).toEqual(['site.down']);
  });

  it('sends no second site.recovered when a deploy went live during the sweep and already ended the incident', async () => {
    const rows = [row()];
    const { projects, probe, sent, sweeps } = setup(rows, { answers: false });
    await sweeps(3);
    // The sweep has read the site as down; activate() clears Down (and reports it) before the probe answers.
    probe.mockImplementationOnce(async () => {
      Object.assign(rows[0].project, { unhealthySince: null, healthReason: null });
      return true;
    });
    await sweeps(1);
    expect(projects.clearHealth).toHaveBeenCalledWith('p1', T0, UPDATED);
    expect(sent()).toEqual(['site.down']);
  });

  it('never checks a site an admin stopped, and clears its old Down without calling it recovered', async () => {
    const rows = [row('p1', { stoppedAt: T0, unhealthySince: T0, healthReason: NO_ANSWER, healthAlertedAt: T0 })];
    const { projects, docker, probe, email, sent, sweeps } = setup(rows, { answers: false });
    await sweeps(4);
    expect(docker.getContainerInfo).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    expect(email.send).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
    expect(projects.setHealth).not.toHaveBeenCalled();
    expect(projects.clearHealth).toHaveBeenCalledTimes(1);
    expect(rows[0].project.unhealthySince).toBeNull();
  });

  it.each([
    ['a crash loop', { ...RUNNING, status: 'restarting' }, 'The app keeps crashing and Docker is restarting it.'],
    ['a missing container', null, "The site's container is missing."],
    ['an exited container', { ...RUNNING, status: 'exited', running: false }, "The app's container has stopped (exited)."],
    ['a container publishing another port', { ...RUNNING, ports: [{ hostPort: 5432, containerPort: 3000 }] }, "The site's container is not the one its live deployment started."],
  ])('reports %s without probing', async (_label, info, reason) => {
    const rows = [row()];
    const { probe, sweeps } = setup(rows, { info });
    await sweeps(3);
    expect(probe).not.toHaveBeenCalled();
    expect(rows[0].project.healthReason).toBe(reason);
  });

  it('aborts with no writes when Docker itself fails', async () => {
    const rows = [row('p1', { unhealthySince: T0, healthReason: NO_ANSWER }), row('p2'), row('p3', { stoppedAt: T0, unhealthySince: T0 })];
    const { service, projects, docker, email } = setup(rows);
    docker.getContainerInfo.mockImplementation(async (name: string) => {
      if (name === 'dropdeploy-site-p2') throw new Error('connect ENOENT /var/run/docker.sock');
      return RUNNING;
    });
    await expect(service.sweep()).rejects.toThrow('ENOENT');
    expect(projects.setHealth).not.toHaveBeenCalled();
    expect(projects.clearHealth).not.toHaveBeenCalled();
    expect(email.send).not.toHaveBeenCalled();
  });

  it('marks but does not email or tell hooks when 5 sites go down at once, nor when they come back', async () => {
    const rows = ['a', 'b', 'c', 'd', 'e'].map((id) => row(id));
    const { email, sent, probe, sweeps } = setup(rows, { answers: false });
    await sweeps(3);
    expect(rows.every((r) => r.project.unhealthySince !== null)).toBe(true);
    expect(email.send).not.toHaveBeenCalled();
    expect(mockLogError).toHaveBeenCalledWith('Possible platform outage', { slugs: ['site-a', 'site-b', 'site-c', 'site-d', 'site-e'] });
    probe.mockResolvedValue(true);
    await sweeps(1);
    expect(rows.every((r) => r.project.unhealthySince === null)).toBe(true);
    expect(sent()).toEqual([]);
  });

  it("marks a suspended owner's site but does not email them", async () => {
    const rows = [row('p1', { user: { email: 'p1@entri.me', suspendedAt: T0 } })];
    const { email, sent, sweeps } = setup(rows, { answers: false });
    await sweeps(3);
    expect(rows[0].project.unhealthySince).toEqual(T0);
    expect(rows[0].project.healthAlertedAt).toBeNull();
    expect(email.send).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
  });

  it('starts a fresh streak when a redeploy moves the site to a new port', async () => {
    const rows = [row()];
    const { projects, email, sweeps } = setup(rows, { answers: false });
    await sweeps(3);
    // activate(): the new deployment is live on 4002 and Down is cleared, while
    // dropdeploy-<slug> is still the old container on 4001 until promoteContainer swaps it.
    rows[0].containerPort = 4002;
    Object.assign(rows[0].project, { unhealthySince: null, healthReason: null });
    projects.setHealth.mockClear();
    email.send.mockClear();
    await sweeps(1);
    expect(projects.setHealth).not.toHaveBeenCalled();
    expect(email.send).not.toHaveBeenCalled();
  });

  it('returns at once when a sweep is already running', async () => {
    const { service, deployments } = setup([row()]);
    await Promise.all([service.sweep(), service.sweep()]);
    expect(deployments.findLiveContainers).toHaveBeenCalledTimes(1);
  });
});

describe('answersHttp', () => {
  it('closes the connection once the status arrives, even while the body keeps streaming', async () => {
    let closed!: Promise<string>;
    const server = http.createServer((_req, res) => {
      closed = new Promise((resolve) => res.once('close', () => resolve('closed')));
      res.writeHead(200);
      const trickle = setInterval(() => res.write('x'), 10);
      res.once('close', () => clearInterval(trickle));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      expect(await answersHttp((server.address() as AddressInfo).port, 10_000)).toBe(true);
      const open = new Promise((resolve) => setTimeout(() => resolve('still open'), 1000).unref());
      expect(await Promise.race([closed, open])).toBe('closed');
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

describe('ProjectRepository.clearHealth', () => {
  it('clears only the incident the sweep saw', async () => {
    (prisma.project.updateMany as jest.Mock).mockResolvedValueOnce({ count: 1 });
    await expect(new ProjectRepository().clearHealth('p1', T0, UPDATED)).resolves.toBe(true);
    expect(prisma.project.updateMany).toHaveBeenCalledWith({
      where: { id: 'p1', unhealthySince: T0 }, data: { unhealthySince: null, healthReason: null, updatedAt: UPDATED },
    });
    await expect(new ProjectRepository().clearHealth('p1', T0, UPDATED)).resolves.toBe(false);
  });
});

describe('DeploymentRepository.findLiveContainers', () => {
  it('reads only live, container-served deployments', async () => {
    await new DeploymentRepository().findLiveContainers();
    expect((prisma.deployment.findMany as jest.Mock).mock.calls[0][0].where).toEqual({
      status: 'DEPLOYED', servingMethod: 'CONTAINER', subdomain: { not: null }, containerPort: { not: null },
    });
  });
});
