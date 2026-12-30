jest.mock('@/lib/proxy-cache', () => ({ clearProxyCache: () => {} }));

import { CourseService } from '@/services/course/course.service';
import { CohortService } from '@/services/cohort/cohort.service';
import { createCourseSchema, updateCourseSchema } from '@/validators/course.validator';
import { updateCohortSchema } from '@/validators/cohort.validator';

const course = { id: 'k1', slug: 'digital-marketing', name: 'Digital Marketing with AI', description: null, entriUrl: null };

function courseSetup(found: unknown = course) {
  const repo = {
    findAll: jest.fn(async () => []),
    findById: jest.fn(async () => found),
    findBySlug: jest.fn(async () => found),
    create: jest.fn(async (data: Record<string, unknown>) => ({ ...course, ...data })),
    update: jest.fn(async (_id: string, data: Record<string, unknown>) => ({ ...course, ...data })),
  };
  const adminActions = { create: jest.fn(async () => ({})) };
  const service = new CourseService(repo as never, { findById: async () => null }, adminActions as never);
  return { service, repo, adminActions };
}

describe('CourseService', () => {
  it('makes the slug from the name when none is given and records the admin action', async () => {
    const { service, repo, adminActions } = courseSetup();
    await service.create({ name: 'Digital Marketing with AI' }, 'admin');
    expect(repo.create).toHaveBeenCalledWith({ name: 'Digital Marketing with AI', slug: 'digital-marketing-with-ai', description: null, entriUrl: null });
    expect(adminActions.create).toHaveBeenCalledWith(expect.objectContaining({ action: 'COURSE_CREATED', targetType: 'COURSE' }));
  });

  it('updates only the fields sent, and 404s an unknown course', async () => {
    const { service, repo } = courseSetup();
    await service.update('k1', { entriUrl: null }, 'admin');
    expect(repo.update).toHaveBeenCalledWith('k1', { entriUrl: null });
    await expect(courseSetup(null).service.update('k1', { name: 'X' }, 'admin')).rejects.toMatchObject({ statusCode: 404 });
    await expect(courseSetup(null).service.getBySlug('nope')).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('course validators', () => {
  it('accept web links only for the enquiry link, and empty clears it', () => {
    expect(createCourseSchema.parse({ name: 'DM', entriUrl: '' }).entriUrl).toBeNull();
    expect(createCourseSchema.safeParse({ name: 'DM', entriUrl: 'javascript:alert(1)' }).success).toBe(false);
    expect(createCourseSchema.safeParse({ name: 'DM', entriUrl: 'https://entri.app/dm' }).success).toBe(true);
    expect(updateCourseSchema.safeParse({ slug: 'Bad Slug' }).success).toBe(false);
  });

  it('let a batch link to a course or unlink it', () => {
    expect(updateCohortSchema.parse({ courseId: null })).toEqual({ courseId: null });
    expect(updateCohortSchema.safeParse({ courseId: '' }).success).toBe(false);
  });
});

describe('CohortService.update with a course', () => {
  const cohort = { id: 'c1', name: 'DM Dec', startsAt: new Date(0), endsAt: new Date(1e12), archivedAt: null };
  const setup = (found: unknown) => {
    const repo = { findById: jest.fn(async () => cohort), update: jest.fn(async () => cohort) };
    const service = new CohortService(
      repo as never, { findById: async () => null } as never, {} as never, {} as never,
      { create: async () => ({}) } as never, { get: async () => ({}) } as never, { findById: async () => found } as never,
    );
    return { service, repo };
  };

  it('links and unlinks a course', async () => {
    const { service, repo } = setup(course);
    await service.update('c1', { courseId: 'k1' }, 'admin');
    expect(repo.update).toHaveBeenLastCalledWith('c1', { course: { connect: { id: 'k1' } } });
    await service.update('c1', { courseId: null }, 'admin');
    expect(repo.update).toHaveBeenLastCalledWith('c1', { course: { disconnect: true } });
  });

  it('refuses an unknown course', async () => {
    const { service, repo } = setup(null);
    await expect(service.update('c1', { courseId: 'k9' }, 'admin')).rejects.toMatchObject({ statusCode: 404 });
    expect(repo.update).not.toHaveBeenCalled();
  });
});
