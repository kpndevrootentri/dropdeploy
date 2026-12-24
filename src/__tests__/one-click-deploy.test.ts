jest.mock('@/lib/redis', () => ({
  withRedisTimeout: jest.requireActual('@/lib/redis').withRedisTimeout,
  getRedisConnection: () => ({ set: async () => 'OK', del: async () => 1, publish: async () => 1 }),
}));
jest.mock('@/services/notification', () => ({ notificationService: { deploymentFinished: async () => {}, siteRecovered: async () => {} } }));

import { DeploymentService } from '@/services/deployment/deployment.service';
import { candidateContainerName } from '@/services/docker/docker.service';

const SHARED = 'dropdeploy-shared/wordpress:0123456789ab';
const createdAt = new Date('2026-12-16T10:00:00Z');

/** A one-click WordPress site's first deploy, with every dependency mocked. */
function deploy({ type = 'WORDPRESS', retained = [] as { id: string; imageTag: string }[] } = {}) {
  const project = { id: 'p1', slug: 'blog', type, source: 'TEMPLATE', githubUrl: null, branch: 'main', useStaticHosting: false, userId: 'owner' };
  const deploymentRepo = {
    findByIdWithProject: jest.fn(async () => ({ id: 'dep-1', rollbackOfId: null, createdAt, project })),
    findById: jest.fn(async () => ({ id: 'dep-1', status: 'BUILDING' })),
    update: jest.fn(async () => ({})),
    saveBuildLog: jest.fn(async () => undefined),
    claimForBuild: jest.fn(async () => true),
    markFailed: jest.fn(async () => true),
    activate: jest.fn(async () => ({ endedIncident: null })),
    findActiveContainerPorts: jest.fn(async () => []),
    findWithRetainedImages: jest.fn(async () => retained),
  };
  const projectRepo = { findStopState: jest.fn(async () => ({ stoppedAt: null, user: { suspendedAt: null } })) };
  const docker = {
    ensureSharedWordPressImage: jest.fn(async () => SHARED),
    startContainer: jest.fn(async () => 4000),
    waitUntilReady: jest.fn(async () => undefined),
    stopAndRemoveContainer: jest.fn(async () => undefined),
    promoteContainer: jest.fn(async () => undefined),
    removeSupersededImages: jest.fn(async () => undefined),
    removeImage: jest.fn(async () => undefined),
  };
  // Any call on git would mean a clone.
  const git = new Proxy({}, { get: () => { throw new Error('git used'); } });
  const envVar = { resolveForDeployment: async () => ({ WP_DEBUG: '0' }) };
  const service = new DeploymentService(
    deploymentRepo as never, projectRepo as never, {} as never, docker as never, git as never, envVar as never,
  );
  return { service, deploymentRepo, docker };
}

describe('a one-click WordPress deploy', () => {
  it('starts a container from the shared image, with nothing cloned or built', async () => {
    const { service, deploymentRepo, docker } = deploy();
    await expect(service.buildAndDeploy('dep-1')).resolves.toMatchObject({ servingMethod: 'CONTAINER', containerPort: 4000, commitHash: '' });
    expect(docker.startContainer).toHaveBeenCalledWith(expect.objectContaining({
      imageName: SHARED,
      projectType: 'WORDPRESS',
      slug: 'blog',
      containerName: candidateContainerName('blog', 'dep-1'),
      envVars: { WP_DEBUG: '0' },
    }));
    // The image is the rollback target, like a built one.
    expect(deploymentRepo.update).toHaveBeenCalledWith('dep-1', { imageTag: SHARED });
    expect(deploymentRepo.activate).toHaveBeenCalled();
    expect(docker.promoteContainer).toHaveBeenCalledWith('blog', candidateContainerName('blog', 'dep-1'));
  });

  it('never removes the shared image when the site fails to start', async () => {
    const { service, deploymentRepo, docker } = deploy();
    docker.waitUntilReady.mockRejectedValueOnce(new Error('did not answer'));
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow('did not answer');
    expect(docker.removeImage).not.toHaveBeenCalled();
    expect(deploymentRepo.markFailed).toHaveBeenCalledWith('dep-1', expect.not.objectContaining({ imageTag: null }));
  });

  it('refuses any framework but WordPress', async () => {
    const { service, docker } = deploy({ type: 'NEXTJS' });
    await expect(service.buildAndDeploy('dep-1')).rejects.toThrow('A one-click site can only run WordPress.');
    expect(docker.startContainer).not.toHaveBeenCalled();
  });

  it('drops old deployments as rollback targets without removing the image other sites run', async () => {
    const retained = ['dep-1', 'dep-0', 'old-1', 'old-2'].map((id) => ({ id, imageTag: SHARED }));
    const { service, deploymentRepo, docker } = deploy({ retained });
    await service.buildAndDeploy('dep-1');
    expect(docker.removeImage).not.toHaveBeenCalled();
    // The newest two stay rollback targets; older ones give up their claim.
    expect(deploymentRepo.update).toHaveBeenCalledWith('old-1', { imageTag: null });
    expect(deploymentRepo.update).toHaveBeenCalledWith('old-2', { imageTag: null });
    expect(deploymentRepo.update).not.toHaveBeenCalledWith('dep-0', { imageTag: null });
  });
});
