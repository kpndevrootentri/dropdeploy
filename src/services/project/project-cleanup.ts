import * as fs from 'fs';
import * as path from 'path';
import { getConfig } from '@/lib/config';
import { createLogger } from '@/lib/logger';
import type { DockerService } from '@/services/docker';

const log = createLogger('project-cleanup');

/**
 * Removes everything a project left on the host: containers, images, data
 * volume, served static files, kept uploads and the git clone.
 *
 * The clone matters most. Slugs are reusable, and the git service reuses any
 * clone it finds under the slug, so a project created later with the same
 * name would otherwise inherit the previous owner's `.git` — their full,
 * possibly private, history and every untracked file.
 */
export async function removeProjectResources(slug: string, docker: DockerService): Promise<void> {
  await docker.stopAndRemoveContainer(`dropdeploy-${slug}`);
  // A deploy's `-next-` candidate too: while it runs, the images and data volume below cannot be removed.
  const containers = await docker.listLabelledContainers().catch((err) => {
    log.warn('Failed to list project containers', { slug, error: String(err) });
    return [];
  });
  for (const c of containers) {
    if (c.slug === slug) await docker.stopAndRemoveContainer(c.name);
  }
  const { STATIC_SERVE_DIR, PROJECTS_DIR, UPLOADS_DIR } = getConfig();
  const rmDir = (dir: string): Promise<void> =>
    fs.promises.rm(path.join(dir, slug), { recursive: true, force: true }).catch(() => {});
  await Promise.all([
    rmDir(STATIC_SERVE_DIR),
    rmDir(UPLOADS_DIR),
    rmDir(PROJECTS_DIR),
    // By name first for an image built before builds were labelled, then every labelled one (rollback images included).
    docker.removeImage(`dropdeploy/${slug}:latest`).then(() => docker.removeProjectImages(slug)),
    // The persistent /data volume goes with the project: a later project
    // reusing this slug must not inherit the previous owner's files.
    docker.removeDataVolume(slug),
  ]);
}
