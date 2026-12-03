import { candidatePrefixFor, containerNameFor, type LabelledContainer } from '@/lib/docker-ops';

/** Same alphabet project slugs are generated from (see project.repository). */
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

/**
 * Project containers whose project no longer exists. Deliberately narrow, as
 * removing one also deletes its images and data volume, and the platform's
 * own app, database and Redis may run in Docker on the same host:
 *
 * - it must carry the `dropdeploy.slug` label (only project images set it, so
 *   platform containers and anything else on the host never match),
 * - its name must be exactly `containerNameFor(label)` (a deploy's temporary
 *   `-next-` candidate never matches; see findLeftoverCandidates),
 * - and no project may have that slug.
 *
 * `projectSlugs` must come from a database read that succeeded; a failed read
 * must abort the cleanup, never be passed as an empty set.
 */
export function findOrphanContainers(containers: LabelledContainer[], projectSlugs: Set<string>): LabelledContainer[] {
  return containers.filter(
    (c) => SLUG.test(c.slug) && c.name === containerNameFor(c.slug) && !projectSlugs.has(c.slug),
  );
}

/**
 * `-next-` candidate containers (see candidateContainerName) not in `keep`.
 * Matched against the container's own slug label, so a project whose slug
 * itself contains `-next-` is never taken for another project's candidate,
 * and only containers started from project images can match.
 *
 * `keep` must come from a database read that succeeded: the candidate names of
 * deployments still QUEUED or BUILDING, and of live ones.
 */
export function findLeftoverCandidates(containers: LabelledContainer[], keep: Set<string>): LabelledContainer[] {
  return containers.filter(
    (c) => SLUG.test(c.slug) && c.name.startsWith(candidatePrefixFor(c.slug)) && !keep.has(c.name),
  );
}
