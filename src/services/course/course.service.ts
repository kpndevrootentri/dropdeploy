import type { Course, Prisma } from '@prisma/client';
import { courseRepository, type CourseWithCount, type ICourseRepository } from '@/repositories/course.repository';
import { userRepository, type IUserRepository } from '@/repositories/user.repository';
import { adminActionRepository, type IAdminActionRepository } from '@/repositories/admin-action.repository';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { slugify } from '@/lib/utils';
import { createLogger } from '@/lib/logger';
import type { CreateCourseDto, UpdateCourseDto } from '@/validators/course.validator';

const log = createLogger('course');

/** Public course pages. Batches link to a course (Cohort.courseId); its verified projects show on the page. */
export class CourseService {
  constructor(
    private readonly repo: ICourseRepository,
    private readonly users: Pick<IUserRepository, 'findById'>,
    private readonly adminActions: Pick<IAdminActionRepository, 'create'>,
  ) {}

  async list(): Promise<CourseWithCount[]> {
    return this.repo.findAll();
  }

  async getBySlug(slug: string): Promise<Course> {
    const course = await this.repo.findBySlug(slug);
    if (!course) throw new NotFoundError('Course');
    return course;
  }

  // ── Admin (callers must require CONTRIBUTOR) ─────────────────────────────

  async create(dto: CreateCourseDto, actorId: string): Promise<Course> {
    const slug = dto.slug ?? slugify(dto.name);
    if (!slug) throw new ValidationError('Give the course a URL name');
    const course = await this.repo.create({ name: dto.name, slug, description: dto.description ?? null, entriUrl: dto.entriUrl ?? null });
    await this.record(actorId, 'COURSE_CREATED', course);
    return course;
  }

  async update(id: string, dto: UpdateCourseDto, actorId: string): Promise<Course> {
    if (!(await this.repo.findById(id))) throw new NotFoundError('Course');
    const data: Prisma.CourseUpdateInput = Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined));
    const course = await this.repo.update(id, data);
    await this.record(actorId, 'COURSE_UPDATED', course, { changed: Object.keys(data) });
    return course;
  }

  private async record(actorId: string, action: string, course: Course, meta?: Prisma.InputJsonValue): Promise<void> {
    try {
      const actor = await this.users.findById(actorId);
      await this.adminActions.create({ actorId, actorEmail: actor?.email ?? 'unknown', action, targetType: 'COURSE', targetId: course.id, targetLabel: course.name, meta });
    } catch (err) {
      log.error('Failed to record admin action', { action, actorId, courseId: course.id, error: String(err) });
    }
  }
}

export const courseService = new CourseService(courseRepository, userRepository, adminActionRepository);
