import type { HubReviewStatus, Prisma, ProjectShowcase } from '@prisma/client';
import { prisma } from '@/lib/prisma';

/** What public pages and GET /api/showcase may see. Never the review note or reviewer id. */
const PUBLIC_FIELDS = {
  id: true, projectId: true, shortDescription: true, tags: true, liveUrl: true, repoUrl: true, contactUrl: true,
  isPublished: true, publishedAt: true, viewCount: true, featured: true, createdAt: true, updatedAt: true,
  verifiedAt: true, reviewChecks: true,
} satisfies Prisma.ProjectShowcaseSelect;

/**
 * The hub shows a showcase only when it is published and verified by a mentor, its owner has turned
 * on their public profile, and the site is public and up. Every public read goes through this.
 */
const HUB_VISIBLE = {
  isPublished: true,
  reviewStatus: 'VERIFIED',
  project: { isPrivate: false, stoppedAt: null, unhealthySince: null, user: { publicProfileAt: { not: null } } },
} satisfies Prisma.ProjectShowcaseWhereInput;

const PUBLIC_SELECT = {
  ...PUBLIC_FIELDS,
  // The name only, and only with the mentor's consent (see toPublic). Never the email.
  reviewer: { select: { name: true, mentorNameConsentAt: true } },
  project: {
    select: {
      // Not githubUrl: owners list their repository through repoUrl, or not at all.
      id: true, name: true, slug: true, type: true,
      // showCourseAt decides whether the course is shown; neither it nor the batch leaves this file (see toPublic).
      user: { select: { name: true, handle: true, showCourseAt: true } },
      cohort: { select: { course: { select: { name: true, slug: true } } } },
    },
  },
} satisfies Prisma.ProjectShowcaseSelect;

type PublicRow = Prisma.ProjectShowcaseGetPayload<{ select: typeof PUBLIC_SELECT }>;

export type ShowcaseWithProject = Omit<PublicRow, 'reviewer' | 'project'> & {
  project: Omit<PublicRow['project'], 'user' | 'cohort'> & { user: { name: string | null; handle: string | null } };
  /** The course of the project's batch, only when the owner agreed to show it. */
  course: { name: string; slug: string } | null;
  /** The verifying mentor's name, when they agreed to be named; otherwise null ("Verified by Entri"). */
  verifiedBy: string | null;
};

/** One project on its own page: also the story, which lists leave out because it is long and they don't show it. */
export type ShowcaseDetail = ShowcaseWithProject & { howBuilt: string | null };

const toPublic = ({ reviewer, project: { user, cohort, ...project }, ...row }: PublicRow): ShowcaseWithProject => ({
  ...row,
  project: { ...project, user: { name: user.name, handle: user.handle } },
  course: (user.showCourseAt && cohort?.course) || null,
  verifiedBy: reviewer?.mentorNameConsentAt && reviewer.name ? reviewer.name : null,
});

/** A learner's public portfolio. */
export interface Portfolio {
  name: string | null;
  handle: string;
  bio: string | null;
  /** Their course, only when they agreed to show it. */
  course: string | null;
  items: ShowcaseWithProject[];
}

export interface UpsertShowcaseDto {
  shortDescription: string;
  tags: string[];
  liveUrl?: string | null;
  repoUrl?: string | null;
  contactUrl?: string | null;
  /** Undefined leaves the saved text unchanged; null clears it. */
  howBuilt?: string | null;
  isPublished: boolean;
}

export interface FindPublishedOptions {
  skip?: number;
  take?: number;
  tag?: string;
  q?: string;
  /** Only projects in this batch. Callers check the viewer may see it (CohortService.exploreFilter). */
  cohortId?: string;
  /** Only projects from batches linked to this course, whose owners agreed to show their course. */
  courseId?: string;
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
  findBySlug(slug: string): Promise<ShowcaseDetail | null>;
  findPublished(opts?: FindPublishedOptions): Promise<PagedShowcase>;
  /** Hub-visible entries for the sitemap, newest change first. */
  findSitemapEntries(): Promise<{ project: { slug: string; user: { handle: string | null } }; updatedAt: Date }[]>;
  /** Whether the hub shows this project's entry right now (HUB_VISIBLE). */
  isHubVisible(projectId: string): Promise<boolean>;
  /** Null unless the user has this handle and has turned on their public profile. */
  findPortfolio(handle: string): Promise<Portfolio | null>;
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

  async findBySlug(slug: string): Promise<ShowcaseDetail | null> {
    const raw = await prisma.projectShowcase.findFirst({
      where: { ...HUB_VISIBLE, project: { ...HUB_VISIBLE.project, slug } },
      select: { ...PUBLIC_SELECT, howBuilt: true },
    });
    return raw && { ...toPublic(raw), howBuilt: raw.howBuilt };
  }

  async findPublished({ skip = 0, take = 12, tag, q, cohortId, courseId }: FindPublishedOptions = {}): Promise<PagedShowcase> {
    const where = {
      ...HUB_VISIBLE,
      ...(tag ? { tags: { has: tag } } : {}),
      project: {
        ...HUB_VISIBLE.project,
        ...(cohortId ? { cohortId } : {}),
        // Listing a project under a course shows its owner's course, so it needs the same consent.
        ...(courseId ? { cohort: { courseId }, user: { ...HUB_VISIBLE.project.user, showCourseAt: { not: null } } } : {}),
      },
      ...(q ? {
        OR: [
          { shortDescription: { contains: q, mode: 'insensitive' as const } },
          { project: { name: { contains: q, mode: 'insensitive' as const } } },
          // Only what the cards show of a learner. Never the email: matching it would let anyone probe it.
          { project: { user: { name: { contains: q, mode: 'insensitive' as const } } } },
          { project: { user: { handle: { contains: q, mode: 'insensitive' as const } } } },
        ],
      } : {}),
    };

    const [rawItems, total] = await Promise.all([
      prisma.projectShowcase.findMany({ where, select: PUBLIC_SELECT, orderBy: [{ featured: 'desc' }, { publishedAt: 'desc' }], skip, take }),
      prisma.projectShowcase.count({ where }),
    ]);
    return { items: rawItems.map(toPublic), total };
  }

  async findSitemapEntries(): Promise<{ project: { slug: string; user: { handle: string | null } }; updatedAt: Date }[]> {
    return prisma.projectShowcase.findMany({
      where: HUB_VISIBLE,
      select: { project: { select: { slug: true, user: { select: { handle: true } } } }, updatedAt: true },
      orderBy: { updatedAt: 'desc' },
    });
  }

  async isHubVisible(projectId: string): Promise<boolean> {
    return (await prisma.projectShowcase.count({ where: { ...HUB_VISIBLE, projectId } })) > 0;
  }

  async findPortfolio(handle: string): Promise<Portfolio | null> {
    const user = await prisma.user.findFirst({
      where: { handle, publicProfileAt: { not: null } },
      select: {
        id: true, name: true, handle: true, bio: true, showCourseAt: true,
        cohortMemberships: { where: { role: 'STUDENT' }, orderBy: { joinedAt: 'desc' }, take: 1, select: { cohort: { select: { program: true, course: { select: { name: true } } } } } },
      },
    });
    if (!user?.handle) return null;
    const cohort = user.cohortMemberships[0]?.cohort;
    const rows = await prisma.projectShowcase.findMany({
      where: { ...HUB_VISIBLE, project: { ...HUB_VISIBLE.project, userId: user.id } },
      select: PUBLIC_SELECT,
      orderBy: { verifiedAt: 'desc' },
    });
    return {
      name: user.name,
      handle: user.handle,
      bio: user.bio,
      course: user.showCourseAt && cohort ? (cohort.course?.name ?? cohort.program) : null,
      items: rows.map(toPublic),
    };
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
        howBuilt: data.howBuilt,
        isPublished: data.isPublished,
        publishedAt: data.isPublished ? new Date() : null,
      },
      update: {
        shortDescription: data.shortDescription,
        tags: data.tags,
        liveUrl: data.liveUrl ?? null,
        repoUrl: data.repoUrl ?? null,
        contactUrl: data.contactUrl ?? null,
        howBuilt: data.howBuilt,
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
