jest.mock('@/lib/redis', () => ({
  withRedisTimeout: jest.requireActual('@/lib/redis').withRedisTimeout,
  getRedisConnection: () => ({ set: async () => 'OK', del: async () => 1, publish: async () => 1 }),
}));
// A failed deploy queues its notifications; the real service would reach for a database.
jest.mock('@/services/notification', () => ({ notificationService: { deploymentFinished: async () => {} } }));
// Folders that do not exist: the cleanup's forced rm of each is a no-op.
jest.mock('@/lib/config', () => {
  const actual = jest.requireActual('@/lib/config');
  return {
    ...actual,
    getConfig: () => ({
      ...actual.getConfig(),
      STATIC_SERVE_DIR: '/nonexistent/static', PROJECTS_DIR: '/nonexistent/projects', UPLOADS_DIR: '/nonexistent/uploads',
    }),
  };
});

import { DeploymentService } from '@/services/deployment/deployment.service';
import { candidateContainerName } from '@/services/docker/docker.service';
import { removeProjectResources } from '@/services/project/project-cleanup';
import { findLeftoverCandidates } from '@/lib/orphan-containers';
import type { LabelledContainer } from '@/lib/docker-ops';

beforeEach(() => jest.clearAllMocks());

describe('removeProjectResources', () => {
  function setup(listLabelledContainers: jest.Mock) {
    const calls: string[] = [];
    const docker = {
      stopAndRemoveContainer: jest.fn(async (name: string) => { calls.push(`container ${name}`); }),
      listLabelledContainers,
      removeImage: jest.fn(async (name: string) => { calls.push(`image ${name}`); }),
      removeProjectImages: jest.fn(async (slug: string) => { calls.push(`images of ${slug}`); }),
      removeSupersededImages: jest.fn(async () => undefined),
      removeDataVolume: jest.fn(async () => { calls.push('volume'); }),
    };
    return { calls, docker };
  }

  it("removes the project's containers, its -next- candidate included, then :latest, every labelled image and the volume", async () => {
    const { calls, docker } = setup(jest.fn(async () => [
      box('dropdeploy-shop-next-aaaaaaaa', 'shop'),
      box('dropdeploy-blog', 'blog'),
      box('dropdeploy-blog-next-bbbbbbbb', 'blog'),
    ]));
    await removeProjectResources('shop', docker as never);
    expect(calls).toEqual([
      'container dropdeploy-shop',
      'container dropdeploy-shop-next-aaaaaaaa',
      'image dropdeploy/shop:latest',
      'volume',
      'images of shop',
    ]);
    // Every labelled image covers the dangling ones as well.
    expect(docker.removeSupersededImages).not.toHaveBeenCalled();
  });

  it('still removes the images and volume when the containers cannot be listed', async () => {
    const { calls, docker } = setup(jest.fn(async () => { throw new Error('docker down'); }));
    await removeProjectResources('shop', docker as never);
    expect(calls).toEqual(['container dropdeploy-shop', 'image dropdeploy/shop:latest', 'volume', 'images of shop']);
  });
});

describe('a container deploy whose switch to live fails', () => {
  const createdAt = new Date('2026-11-30T10:00:00Z');

  /** A rollback deployment: it skips clone and build and goes straight to the container. */
  function build({ activate, status }: { activate: jest.Mock; status: string | Error | null }) {
    const project = { id: 'p1', slug: 'shop', type: 'NODEJS', useStaticHosting: false, githubUrl: 'https://github.com/o/shop', userId: 'owner' };
    const projectRepo = { findStopState: jest.fn(async () => ({ stoppedAt: null, user: { suspendedAt: null } })) };
    const deploymentRepo = {
      findByIdWithProject: jest.fn(async () => ({ id: 'dep-2', rollbackOfId: 'dep-1', createdAt, project })),
      findById: jest.fn(async (id: string) => {
        if (id === 'dep-1') return { id: 'dep-1', projectId: 'p1', imageTag: 'dropdeploy/shop:d-dep-1', commitHash: 'abc1234' };
        if (status instanceof Error) throw status;
        return status === null ? null : { id: 'dep-2', status };
      }),
      update: jest.fn(async () => ({})),
      claimForBuild: jest.fn(async () => true),
      markFailed: jest.fn(async () => true),
      activate,
      findActiveContainerPorts: jest.fn(async () => []),
      findWithRetainedImages: jest.fn(async () => []),
    };
    const docker = {
      startContainer: jest.fn(async () => 4000),
      waitUntilReady: jest.fn(async () => undefined),
      stopAndRemoveContainer: jest.fn(async () => undefined),
      promoteContainer: jest.fn(async () => undefined),
      removeSupersededImages: jest.fn(async () => undefined),
      removeImage: jest.fn(async () => undefined),
    };
    const envVar = { resolveForDeployment: async () => ({}) };
    const service = new DeploymentService(
      deploymentRepo as never, projectRepo as never, {} as never, docker as never, {} as never, envVar as never,
    );
    return { service, deploymentRepo, docker };
  }
  const candidate = candidateContainerName('shop', 'dep-2');

  const lostConnection = () => jest.fn(async () => { throw new Error('connection lost'); });

  it.each([
    ['the row is not live', 'BUILDING'],
    ['the row cannot be read back', new Error('database unreachable')],
  ])('fails the deployment with the original error, then removes the candidate, when %s', async (_, status) => {
    const { service, deploymentRepo, docker } = build({ activate: lostConnection(), status });
    await expect(service.buildAndDeploy('dep-2')).rejects.toThrow('connection lost');
    expect(docker.stopAndRemoveContainer).toHaveBeenCalledWith(candidate);
    expect(docker.promoteContainer).not.toHaveBeenCalled();
    expect(deploymentRepo.markFailed).toHaveBeenCalledWith('dep-2', expect.objectContaining({ failureReason: expect.stringContaining('connection lost') }));
    // Only once markFailed's guard has proved the row never went live.
    expect(deploymentRepo.markFailed.mock.invocationCallOrder[0]).toBeLessThan(docker.stopAndRemoveContainer.mock.invocationCallOrder[0]);
  });

  it('keeps the candidate when markFailed finds the row live after all and it cannot be read back', async () => {
    const { service, deploymentRepo, docker } = build({ activate: lostConnection(), status: new Error('database unreachable') });
    deploymentRepo.markFailed.mockResolvedValueOnce(false);
    await expect(service.buildAndDeploy('dep-2')).rejects.toThrow('connection lost');
    expect(docker.stopAndRemoveContainer).not.toHaveBeenCalled();
  });

  it('removes the candidate when markFailed finds no row (the project was deleted mid-deploy)', async () => {
    const { service, deploymentRepo, docker } = build({ activate: lostConnection(), status: null });
    deploymentRepo.markFailed.mockResolvedValueOnce(false);
    await expect(service.buildAndDeploy('dep-2')).rejects.toThrow('connection lost');
    expect(docker.stopAndRemoveContainer).toHaveBeenCalledWith(candidate);
  });

  it('promotes the candidate when the switch committed and only its reply was lost', async () => {
    const { service, deploymentRepo, docker } = build({ activate: lostConnection(), status: 'DEPLOYED' });
    await expect(service.buildAndDeploy('dep-2')).resolves.toMatchObject({ servingMethod: 'CONTAINER' });
    expect(docker.promoteContainer).toHaveBeenCalledWith('shop', candidate);
    expect(docker.stopAndRemoveContainer).not.toHaveBeenCalled();
    expect(deploymentRepo.markFailed).not.toHaveBeenCalled();
  });

  it('leaves the candidate to be promoted when the switch succeeds', async () => {
    const { service, docker } = build({ activate: jest.fn(async () => ({})), status: 'DEPLOYED' });
    await expect(service.buildAndDeploy('dep-2')).resolves.toMatchObject({ servingMethod: 'CONTAINER' });
    expect(docker.stopAndRemoveContainer).not.toHaveBeenCalled();
    expect(docker.promoteContainer).toHaveBeenCalledWith('shop', candidate);
  });
});

const box = (name: string, slug: string): LabelledContainer => ({ name, slug, state: 'running' });

describe('findLeftoverCandidates', () => {
  it("matches only -next- candidates of the container's own labelled project that are not kept", () => {
    const containers = [
      box('dropdeploy-shop', 'shop'), // live container
      box('dropdeploy-shop-next-aaaaaaaa', 'shop'), // leftover
      box('dropdeploy-shop-next-bbbbbbbb', 'shop'), // kept: its deployment is still building
      box('dropdeploy-shop-next-x', 'shop-next-x'), // a project whose slug contains -next-: its live container
      box('dropdeploy-blog-next-cccccccc', 'shop'), // name of another project than its label
      box('dropdeploy-BAD-next-dddddddd', 'BAD'), // not a slug
      box('postgres', ''), // not a project container
    ];
    const leftovers = findLeftoverCandidates(containers, new Set(['dropdeploy-shop-next-bbbbbbbb']));
    expect(leftovers.map((c) => c.name)).toEqual(['dropdeploy-shop-next-aaaaaaaa']);
  });
});

describe('DeploymentService.settleLeftoverCandidates', () => {
  function setup(containers: LabelledContainer[], owners: { id: string; status: string; project: { slug: string } }[]) {
    const order: string[] = [];
    const deploymentRepo = {
      findUnfinishedOrLive: jest.fn(async () => { order.push('db'); return owners; }),
    };
    const docker = {
      listLabelledContainers: jest.fn(async () => { order.push('docker'); return containers; }),
      stopAndRemoveContainer: jest.fn(async () => undefined),
      promoteContainer: jest.fn(async () => undefined),
    };
    const service = new DeploymentService(deploymentRepo as never, {} as never, {} as never, docker as never, {} as never, {} as never);
    return { service, deploymentRepo, docker, order };
  }

  it('removes -next- candidates of finished deployments, keeps building and queued ones and promotes live ones', async () => {
    const building = 'ck00000000000000building';
    const queued = 'ck000000000000000queued1';
    const live = 'ck0000000000000000live01';
    const failed = 'ck00000000000000failed01';
    const liveWithoutCandidate = 'ck0000000000000000live02';
    const { service, docker, order } = setup(
      [
        box('dropdeploy-shop', 'shop'),
        box(candidateContainerName('shop', failed), 'shop'),
        box(candidateContainerName('shop', building), 'shop'),
        box(candidateContainerName('blog', queued), 'blog'),
        box(candidateContainerName('docs', live), 'docs'),
        box(candidateContainerName('gone', 'ck0000000000000deleted1'), 'gone'),
      ],
      [
        { id: building, status: 'BUILDING', project: { slug: 'shop' } },
        { id: queued, status: 'QUEUED', project: { slug: 'blog' } },
        { id: live, status: 'DEPLOYED', project: { slug: 'docs' } },
        { id: liveWithoutCandidate, status: 'DEPLOYED', project: { slug: 'news' } },
      ],
    );
    await service.settleLeftoverCandidates();
    expect(docker.stopAndRemoveContainer.mock.calls).toEqual([
      [candidateContainerName('shop', failed)],
      [candidateContainerName('gone', 'ck0000000000000deleted1')],
    ]);
    // The worker stopped between the switch to live and the rename: the candidate already serves the site.
    expect(docker.promoteContainer.mock.calls).toEqual([['docs', candidateContainerName('docs', live)]]);
    // Containers are listed before the database read, so a deploy starting in between is never in the list.
    expect(order).toEqual(['docker', 'db']);
  });

  it('removes nothing when the database read fails', async () => {
    const { service, deploymentRepo, docker } = setup([box(candidateContainerName('shop', 'ck00000000000000failed01'), 'shop')], []);
    deploymentRepo.findUnfinishedOrLive.mockRejectedValueOnce(new Error('database unreachable'));
    await expect(service.settleLeftoverCandidates()).rejects.toThrow('database unreachable');
    expect(docker.stopAndRemoveContainer).not.toHaveBeenCalled();
    expect(docker.promoteContainer).not.toHaveBeenCalled();
  });

  it("never promotes another project's live container whose slug ends in the candidate's -next- suffix", async () => {
    const live = 'ck000000000000000abcd1234';
    const name = candidateContainerName('shop', live); // dropdeploy-shop-next-abcd1234
    const { service, docker } = setup(
      [box('dropdeploy-shop', 'shop'), box(name, 'shop-next-abcd1234')],
      [{ id: live, status: 'DEPLOYED', project: { slug: 'shop' } }],
    );
    await service.settleLeftoverCandidates();
    expect(docker.promoteContainer).not.toHaveBeenCalled();
    expect(docker.stopAndRemoveContainer).not.toHaveBeenCalled();
  });

  it('still promotes the other live candidates when one promotion fails', async () => {
    const first = 'ck0000000000000000live01';
    const second = 'ck0000000000000000live02';
    const { service, docker } = setup(
      [box(candidateContainerName('docs', first), 'docs'), box(candidateContainerName('news', second), 'news')],
      [
        { id: first, status: 'DEPLOYED', project: { slug: 'docs' } },
        { id: second, status: 'DEPLOYED', project: { slug: 'news' } },
      ],
    );
    docker.promoteContainer.mockRejectedValueOnce(new Error('409 conflict'));
    await expect(service.settleLeftoverCandidates()).resolves.toBeUndefined();
    expect(docker.promoteContainer.mock.calls).toEqual([
      ['docs', candidateContainerName('docs', first)],
      ['news', candidateContainerName('news', second)],
    ]);
  });
});
