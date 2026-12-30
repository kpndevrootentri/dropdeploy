import {
  showcaseRepository,
  type IShowcaseRepository,
  type ShowcaseDetail,
  type UpsertShowcaseDto,
  type PagedShowcase,
  type FindPublishedOptions,
  type AdminShowcaseRow,
  type Portfolio,
} from '@/repositories/showcase.repository';
import { projectRepository, type IProjectRepository } from '@/repositories/project.repository';
import { auditLogRepository, type IAuditLogRepository } from '@/repositories/audit-log.repository';
import { createLogger } from '@/lib/logger';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import type { ProjectShowcase } from '@prisma/client';
import { HOW_BUILT_MAX, SHOWCASE_TAGS, type ShowcaseTag } from '@/lib/showcase-tags';

const MAX_LINK_LENGTH = 2048;

const log = createLogger('showcase');

const LINKS = ['liveUrl', 'repoUrl', 'contactUrl'] as const;

/**
 * Showcase links are rendered as `href`s on the public explore pages, so only
 * ordinary web (and, for contact, mail) links are accepted. React blocks
 * `javascript:` at render time; this also keeps out `data:`, `file:`, custom
 * app schemes and unbounded strings.
 */
function assertPublicLink(value: string | null | undefined, label: string, protocols: string[]): void {
  if (!value) return;
  if (value.length > MAX_LINK_LENGTH) {
    throw new ValidationError(`${label} must be ${MAX_LINK_LENGTH} characters or less`);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ValidationError(`${label} must be a full URL, e.g. https://example.com`);
  }
  if (!protocols.includes(url.protocol)) {
    throw new ValidationError(`${label} must start with ${protocols.map((p) => p.replace(':', '')).join(' or ')}`);
  }
}

export class ShowcaseService {
  constructor(
    private readonly showcaseRepo: IShowcaseRepository,
    private readonly projectRepo: IProjectRepository,
    private readonly auditLog: Pick<IAuditLogRepository, 'create'> = auditLogRepository,
  ) {}

  async getByProjectId(projectId: string, userId: string): Promise<ProjectShowcase | null> {
    const project = await this.projectRepo.findById(projectId);
    if (!project || project.userId !== userId) throw new NotFoundError('Project');
    return this.showcaseRepo.findByProjectId(projectId);
  }

  async upsert(projectId: string, userId: string, data: UpsertShowcaseDto): Promise<ProjectShowcase> {
    const project = await this.projectRepo.findById(projectId);
    if (!project || project.userId !== userId) throw new NotFoundError('Project');

    // Postgres text cannot store it, so the save would fail with a 500.
    if ([data.shortDescription, data.howBuilt, data.liveUrl, data.repoUrl, data.contactUrl].some((v) => v?.includes('\0'))) {
      throw new ValidationError('Text cannot contain null characters');
    }
    if (!data.shortDescription?.trim()) {
      throw new ValidationError('Short description is required');
    }
    if (data.shortDescription.length > 140) {
      throw new ValidationError('Short description must be 140 characters or less');
    }
    if (!Array.isArray(data.tags) || data.tags.length === 0) {
      throw new ValidationError('At least one skill is required');
    }
    if (data.tags.length > 3) {
      throw new ValidationError('Maximum 3 skills allowed');
    }
    const invalidTags = data.tags.filter((t) => !SHOWCASE_TAGS.includes(t as ShowcaseTag));
    if (invalidTags.length > 0) {
      throw new ValidationError(`Invalid skills: ${invalidTags.join(', ')}`);
    }
    // Undefined leaves the saved text alone; blank clears it.
    const howBuilt = data.howBuilt === undefined ? undefined : data.howBuilt?.trim() || null;
    if (howBuilt && howBuilt.length > HOW_BUILT_MAX) {
      throw new ValidationError(`How you built it must be ${HOW_BUILT_MAX} characters or less`);
    }
    assertPublicLink(data.liveUrl, 'Live URL', ['http:', 'https:']);
    assertPublicLink(data.repoUrl, 'Repository URL', ['http:', 'https:']);
    assertPublicLink(data.contactUrl, 'Contact URL', ['http:', 'https:', 'mailto:']);

    const before = await this.showcaseRepo.findByProjectId(projectId);
    const saved = await this.showcaseRepo.upsert(projectId, { ...data, howBuilt });
    // A mentor checked the links as they were. Wording and tags may change and keep the badge; a new
    // link sends the entry back to draft. setReview runs after the save, so a decision made meanwhile is reset too.
    const linksChanged = before && LINKS.some((k) => (before[k] ?? null) !== (data[k] ?? null));
    if (linksChanged && (await this.showcaseRepo.setReview(projectId, ['SUBMITTED', 'VERIFIED'], { reviewStatus: 'DRAFT', verifiedAt: null, reviewChecks: [], reviewNote: null }))) {
      await this.auditLog
        .create({ action: 'HUB_RESET', targetKey: project.slug, userId, projectId })
        .catch((err: unknown) => log.error('Failed to write audit log', { action: 'HUB_RESET', projectId, error: String(err) }));
      return (await this.showcaseRepo.findByProjectId(projectId)) ?? saved;
    }
    return saved;
  }

  // ── Admin (no ownership check; callers must require CONTRIBUTOR) ─────────

  async adminList(): Promise<AdminShowcaseRow[]> {
    return this.showcaseRepo.listAll();
  }

  /**
   * Unpublish, republish or feature an entry. Republishing is limited to
   * entries that were published before (an owner's unpublish clears
   * `publishedAt`; an admin's keeps it), so an admin never publishes a draft
   * the owner chose not to. The owner can still edit and republish.
   */
  async adminSetFlags(projectId: string, flags: { isPublished?: boolean; featured?: boolean }): Promise<ProjectShowcase> {
    const updated = await this.showcaseRepo.setFlags(projectId, flags);
    if (updated) return updated;
    // Nothing matched: the entry is gone, or it is (now) a draft.
    if (!(await this.showcaseRepo.findByProjectId(projectId))) throw new NotFoundError('Showcase');
    throw new ConflictError('Only the owner can publish a draft');
  }

  async getPublished(opts?: FindPublishedOptions): Promise<PagedShowcase> {
    return this.showcaseRepo.findPublished(opts);
  }

  /** A learner's portfolio; 404 unless they turned on their public profile. */
  async getPortfolio(handle: string): Promise<Portfolio> {
    const portfolio = await this.showcaseRepo.findPortfolio(handle.toLowerCase());
    if (!portfolio) throw new NotFoundError('Portfolio');
    return portfolio;
  }

  async getPublicBySlug(slug: string): Promise<ShowcaseDetail> {
    const showcase = await this.showcaseRepo.findBySlug(slug);
    if (!showcase) throw new NotFoundError('Showcase');
    // increment async, don't block response
    this.showcaseRepo.incrementViewCount(showcase.projectId).catch(() => {});
    return showcase;
  }
}

export const showcaseService = new ShowcaseService(showcaseRepository, projectRepository);
