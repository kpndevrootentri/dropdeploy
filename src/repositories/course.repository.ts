import type { Course, Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { ConflictError } from '@/lib/errors';

export type CourseWithCount = Course & { _count: { cohorts: number } };

export interface ICourseRepository {
  /** By name, with the number of batches linked to each. */
  findAll(): Promise<CourseWithCount[]>;
  findById(id: string): Promise<Course | null>;
  findBySlug(slug: string): Promise<Course | null>;
  /** Both throw ConflictError when the slug is taken. */
  create(data: Prisma.CourseCreateInput): Promise<Course>;
  update(id: string, data: Prisma.CourseUpdateInput): Promise<Course>;
}

const slugTaken = (err: unknown): never => {
  if ((err as { code?: string })?.code === 'P2002') throw new ConflictError('Another course has that URL name');
  throw err;
};

export class CourseRepository implements ICourseRepository {
  async findAll(): Promise<CourseWithCount[]> {
    return prisma.course.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { cohorts: true } } } });
  }

  async findById(id: string): Promise<Course | null> {
    return prisma.course.findUnique({ where: { id } });
  }

  async findBySlug(slug: string): Promise<Course | null> {
    return prisma.course.findUnique({ where: { slug } });
  }

  async create(data: Prisma.CourseCreateInput): Promise<Course> {
    return prisma.course.create({ data }).catch(slugTaken);
  }

  async update(id: string, data: Prisma.CourseUpdateInput): Promise<Course> {
    return prisma.course.update({ where: { id }, data }).catch(slugTaken);
  }
}

export const courseRepository = new CourseRepository();
