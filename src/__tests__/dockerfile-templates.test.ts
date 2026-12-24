import { PROJECT_TYPES } from '@/types/project.types';
import {
  CONTAINER_PORTS,
  DOCKERFILE_TEMPLATES,
  djangoDockerfile,
  injectBuildArgs,
  isPublicBuildEnv,
  ONE_CLICK_WORDPRESS_CONFIG,
  WORDPRESS_CONFIG,
  WORDPRESS_CONFIG_FILE,
  type DockerfileProjectType,
  withCacheMounts,
} from '@/services/docker/dockerfile.templates';
import { ONE_CLICK_WORDPRESS_IMAGE, isSharedImage } from '@/services/docker/one-click-wordpress';
import { DockerService } from '@/services/docker/docker.service';

const dockerfiles: [string, string, DockerfileProjectType][] = [
  ...Object.entries(DOCKERFILE_TEMPLATES).map(([type, t]) => [type, t, type as DockerfileProjectType] as [string, string, DockerfileProjectType]),
  ['DJANGO (gunicorn)', djangoDockerfile({ settings: 'mysite.settings' }), 'DJANGO'],
];

it('has a template for every project type', () => {
  expect(Object.keys(DOCKERFILE_TEMPLATES)).toEqual(expect.arrayContaining([...PROJECT_TYPES]));
});

describe.each(dockerfiles)('%s', (_name, dockerfile, type) => {
  it('exposes the port the container is published on', () => {
    const exposed = [...dockerfile.matchAll(/^EXPOSE (\d+)$/gm)].map((m) => Number(m[1]));
    expect(exposed.at(-1)).toBe(CONTAINER_PORTS[type]);
  });

  it('runs its final stage as an unprivileged user, unless it is nginx', () => {
    const finalStage = dockerfile.split(/^FROM /m).at(-1)!;
    if (finalStage.startsWith('nginx:alpine')) return;
    // Docker runs as the last USER; root by name or uid 0 is still root.
    const lastUser = [...finalStage.matchAll(/^USER (\S+)$/gm)].at(-1)?.[1];
    expect(lastUser).toBeDefined();
    expect(lastUser).not.toMatch(/^(root|0)(:|$)/);
  });

  it('leaves no build-args placeholder behind', () => {
    expect(injectBuildArgs(dockerfile, [])).not.toContain('{{BUILD_ARGS}}');
    expect(injectBuildArgs(dockerfile, ['VITE_API'])).not.toContain('{{BUILD_ARGS}}');
  });
});

it('copies WordPress as root once, without a chown that would store it twice', () => {
  expect(DOCKERFILE_TEMPLATES.WORDPRESS).toContain('cp -a --no-preserve=ownership /usr/src/wordpress/.');
  expect(DOCKERFILE_TEMPLATES.WORDPRESS).not.toMatch(/chown -R/);
});

it('declares build args in the build stage, before the build runs', () => {
  const dockerfile = injectBuildArgs(DOCKERFILE_TEMPLATES.NEXTJS, ['NEXT_PUBLIC_A', 'NEXT_PUBLIC_B']);
  const args = 'ARG NEXT_PUBLIC_A\nENV NEXT_PUBLIC_A=$NEXT_PUBLIC_A\nARG NEXT_PUBLIC_B\nENV NEXT_PUBLIC_B=$NEXT_PUBLIC_B\n';
  expect(dockerfile).toContain(args);
  expect(dockerfile.indexOf(args)).toBeLessThan(dockerfile.indexOf('RUN npm run build'));
  expect(injectBuildArgs(DOCKERFILE_TEMPLATES.NEXTJS, [])).not.toContain('ARG ');
});

it.each([
  ['NEXTJS', 'NEXT_PUBLIC_API', true],
  ['NEXTJS', 'VITE_API', false],
  ['NEXTJS', 'DATABASE_URL', false],
  ['REACT', 'VITE_API', true],
  ['REACT', 'REACT_APP_API', true],
  ['VUE', 'VUE_APP_API', true],
  ['SVELTE', 'PUBLIC_API', true],
  ['NODEJS', 'NEXT_PUBLIC_API', false],
])('isPublicBuildEnv(%s, %s) is %s', (type, key, expected) => {
  expect(isPublicBuildEnv(type, key)).toBe(expected);
});

describe('getDockerfileForProject', () => {
  const docker = new DockerService({ socketPath: '/nonexistent.sock' });

  it('builds a static export for a Next.js project on static hosting', () => {
    expect(docker.getDockerfileForProject({ type: 'NEXTJS', useStaticHosting: true } as never))
      .toBe(withCacheMounts(injectBuildArgs(DOCKERFILE_TEMPLATES.NEXTJS_STATIC, []), null));
    expect(docker.getDockerfileForProject({ type: 'NEXTJS', useStaticHosting: false } as never))
      .toBe(withCacheMounts(injectBuildArgs(DOCKERFILE_TEMPLATES.NEXTJS, []), null));
  });

  it('prunes dev packages only in a Next.js server build, and only when asked', () => {
    expect(docker.getDockerfileForProject({ type: 'NEXTJS', useStaticHosting: false } as never, { pruneDev: ['eslint'] })).toContain('npm prune --omit=dev');
    for (const project of [{ type: 'NEXTJS', useStaticHosting: true }, { type: 'NODEJS' }, { type: 'REACT' }]) {
      expect(docker.getDockerfileForProject(project as never, { pruneDev: ['eslint'] })).not.toContain('npm prune');
    }
  });

  it('falls back to the static template for an unknown type', () => {
    expect(docker.getDockerfileForProject({ type: 'COBOL' } as never)).toBe(DOCKERFILE_TEMPLATES.STATIC);
  });
});

describe('one-click WordPress image', () => {
  const { name, files } = ONE_CLICK_WORDPRESS_IMAGE;

  it('lives outside dropdeploy/<slug>, so no project cleanup can match it', () => {
    expect(name).toMatch(/^dropdeploy-shared\/wordpress:[0-9a-f]{12}$/);
    expect(isSharedImage(name)).toBe(true);
    expect(isSharedImage('dropdeploy/wordpress:latest')).toBe(false);
  });

  it('runs unprivileged on the WordPress port, with plugins and themes on the /data volume', () => {
    expect(files.Dockerfile).toMatch(/^USER www-data$/m);
    expect(files.Dockerfile).toContain(`EXPOSE ${CONTAINER_PORTS.WORDPRESS}`);
    expect(files.Dockerfile).toContain('Alias /wp-content /data/wp-content');
    expect(files[WORDPRESS_CONFIG_FILE]).toBe(ONE_CLICK_WORDPRESS_CONFIG);
    expect(ONE_CLICK_WORDPRESS_CONFIG).toContain("define('WP_CONTENT_DIR', '/data/wp-content');");
    expect(ONE_CLICK_WORDPRESS_CONFIG).not.toContain('DISALLOW_FILE_MODS');
  });

  it('leaves repo WordPress sites locked to their repository', () => {
    expect(WORDPRESS_CONFIG).toContain("define('DISALLOW_FILE_MODS', true);");
    expect(WORDPRESS_CONFIG).not.toContain('WP_CONTENT_DIR');
  });

  it('fits heavy plugins in the container: 3 Apache workers and 128M for wp-admin', () => {
    expect(files.Dockerfile).toContain("'  MaxRequestWorkers 3' \\");
    expect(ONE_CLICK_WORDPRESS_CONFIG).toContain("define('WP_MAX_MEMORY_LIMIT', '128M');");
  });

  it('turns off keep-alive in both WordPress images so idle proxy connections never hold a worker', () => {
    // In conf-enabled, which apache2.conf includes after its own "KeepAlive On", so this line wins.
    const inConfEnabled = /'KeepAlive Off' \\\n(?:\s+'[^\n]*' \\\n)*\s+> \/etc\/apache2\/conf-enabled\/dropdeploy\.conf/;
    expect(files.Dockerfile).toMatch(inConfEnabled);
    expect(DOCKERFILE_TEMPLATES.WORDPRESS).toMatch(inConfEnabled);
  });

  it('leaves the repo WordPress image at 6 workers and the default wp-admin limit', () => {
    expect(DOCKERFILE_TEMPLATES.WORDPRESS).toContain("'  MaxRequestWorkers 6' \\");
    expect(WORDPRESS_CONFIG).not.toContain('WP_MAX_MEMORY_LIMIT');
  });
});
