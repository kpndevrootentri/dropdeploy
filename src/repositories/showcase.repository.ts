import type { HubReviewStatus, Prisma, ProjectShowcase } from '@prisma/client';
import { prisma } from '@/lib/prisma';

/** What public pages and GET /api/showcase may see. Never the review note or reviewer id. */
const PUBLIC_FIELDS = {
  id: true, projectId: true, shortDescription: true, tags: true, liveUrl: true, repoUrl: true, contactUrl: true,
  isPublished: true, publishedAt: true, viewCount: true, featured: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ProjectShowcaseSelect;

export type ShowcaseWithProject = Prisma.ProjectShowcaseGetPayload<{ select: typeof PUBLIC_FIELDS }> & {
  project: {
    id: string;
    name: string;
    slug: string;
    type: string;
    githubUrl: string | null;
    user: { handle: string };
  };
};

export interface UpsertShowcaseDto {
  shortDescription: string;
  tags: string[];
  liveUrl?: string | null;
  repoUrl?: string | null;
  contactUrl?: string | null;
  isPublished: boolean;
}

export interface FindPublishedOptions {
  skip?: number;
  take?: number;
  tag?: string;
  q?: string;
  /** Only projects in this batch. Callers check the viewer may see it (CohortService.exploreFilter). */
  cohortId?: string;
}

export interface PagedShowcase {
  items: ShowcaseWithProject[];
  total: number;
}

/** One row of the admin showcase table. */
export type AdminShowcaseRow = Pick<
  ProjectShowcase,
  'projectId' | 'shortDescription' | 'isPublished' | 'publishedAt' | 'featured' | 'viewCount' | 'updatedAt' | 'reviewStatus' | 'verifiedAt'
> & { project: { name: string; slug: string; user: { email: string } }; reviewer: { name: string | null; email: string } | null };

export interface IShowcaseRepository {
  findByProjectId(projectId: string): Promise<ProjectShowcase | null>;
  /** Every entry, published or not, for the admin panel. */
  listAll(): Promise<AdminShowcaseRow[]>;
  /**
   * Admin moderation: publish state and/or featured flag only. Publishing only
   * matches an entry that was published before (`publishedAt` set); null when
   * nothing matched.
   */
  setFlags(projectId: string, flags: { isPublished?: boolean; featured?: boolean }): Promise<ProjectShowcase | null>;
  /**
   * Moves the hub review on, only from one of the `from` statuses, in one statement, so two
   * mentors (or a mentor and the owner withdrawing) cannot both win. False when nothing matched.
   */
  setReview(projectId: string, from: HubReviewStatus[], data: Prisma.ProjectShowcaseUncheckedUpdateManyInput): Promise<boolean>;
  findBySlug(slug: string): Promise<ShowcaseWithProject | null>;
  findPublished(opts?: FindPublishedOptions): Promise<PagedShowcase>;
  upsert(projectId: string, data: UpsertShowcaseDto): Promise<ProjectShowcase>;
  incrementViewCount(projectId: string): Promise<void>;
}

export class ShowcaseRepository implements IShowcaseRepository {
  async findByProjectId(projectId: string): Promise<ProjectShowcase | null> {
    return prisma.projectShowcase.findUnique({ where: { projectId } });
  }

  async listAll(): Promise<AdminShowcaseRow[]> {
    return prisma.projectShowcase.findMany({
      orderBy: [{ featured: 'desc' }, { viewCount: 'desc' }],
      select: {
        projectId: true,
        shortDescription: true,
        isPublished: true,
        publishedAt: true,
        featured: true,
        viewCount: true,
        updatedAt: true,
        reviewStatus: true,
        verifiedAt: true,
        project: { select: { name: true, slug: true, user: { select: { email: true } } } },
        reviewer: { select: { name: true, email: true } },
      },
    });
  }

  /**
   * Leaves `publishedAt` alone, so an admin unpublish can be undone with the
   * original date. The draft check sits in the same statement as the write, so
   * it cannot race an owner's unpublish (which clears `publishedAt`).
   */
  async setFlags(projectId: string, flags: { isPublished?: boolean; featured?: boolean }): Promise<ProjectShowcase | null> {
    const { count } = await prisma.projectShowcase.updateMany({
      where: { projectId, ...(flags.isPublished ? { publishedAt: { not: null } } : {}) },
      data: flags,
    });
    return count ? prisma.projectShowcase.findUnique({ where: { projectId } }) : null;
  }

  async setReview(projectId: string, from: HubReviewStatus[], data: Prisma.ProjectShowcaseUncheckedUpdateManyInput): Promise<boolean> {
    const { count } = await prisma.projectShowcase.updateMany({ where: { projectId, reviewStatus: { in: from } }, data });
    return count > 0;
  }

  async findBySlug(slug: string): Promise<ShowcaseWithProject | null> {
    const raw = await prisma.projectShowcase.findFirst({
      where: { project: { slug }, isPublished: true },
      select: {
        ...PUBLIC_FIELDS,
        project: {
          select: { id: true, name: true, slug: true, type: true, githubUrl: true, user: { select: { email: true } } },
        },
      },
    });
    if (!raw) return null;
    return { ...raw, project: { ...raw.project, user: { handle: raw.project.user.email.split('@')[0] } } };
  }

  async findPublished({ skip = 0, take = 12, tag, q, cohortId }: FindPublishedOptions = {}): Promise<PagedShowcase> {
    const where = {
      isPublished: true,
      ...(tag ? { tags: { has: tag } } : {}),
      ...(cohortId ? { project: { cohortId } } : {}),
      ...(q ? {
        OR: [
          { shortDescription: { contains: q, mode: 'insensitive' as const } },
          { project: { name: { contains: q, mode: 'insensitive' as const } } },
        ],
      } : {}),
    };

    const select = {
      ...PUBLIC_FIELDS,
      project: {
        select: { id: true, name: true, slug: true, type: true, githubUrl: true, user: { select: { email: true } } },
      },
    };

    const [rawItems, total] = await Promise.all([
      prisma.projectShowcase.findMany({ where, select, orderBy: [{ featured: 'desc' }, { publishedAt: 'desc' }], skip, take }),
      prisma.projectShowcase.count({ where }),
    ]);

    const items: ShowcaseWithProject[] = rawItems.map((raw) => ({
      ...raw,
      project: { ...raw.project, user: { handle: raw.project.user.email.split('@')[0] } },
    }));
    return { items, total };
  }

  async upsert(projectId: string, data: UpsertShowcaseDto): Promise<ProjectShowcase> {
    const publishedAt = data.isPublished
      ? (await prisma.projectShowcase.findUnique({ where: { projectId } }))?.publishedAt ?? new Date()
      : null;

    return prisma.projectShowcase.upsert({
      where: { projectId },
      create: {
        projectId,
        shortDescription: data.shortDescription,
        tags: data.tags,
        liveUrl: data.liveUrl ?? null,
        repoUrl: data.repoUrl ?? null,
        contactUrl: data.contactUrl ?? null,
        isPublished: data.isPublished,
        publishedAt: data.isPublished ? new Date() : null,
      },
      update: {
        shortDescription: data.shortDescription,
        tags: data.tags,
        liveUrl: data.liveUrl ?? null,
        repoUrl: data.repoUrl ?? null,
        contactUrl: data.contactUrl ?? null,
        isPublished: data.isPublished,
        publishedAt,
      },
    });
  }

  async incrementViewCount(projectId: string): Promise<void> {
    await prisma.projectShowcase.update({
      where: { projectId },
      data: { viewCount: { increment: 1 } },
    });
  }
}

export const showcaseRepository = new ShowcaseRepository();
