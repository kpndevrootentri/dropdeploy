import { z } from 'zod';

const url = z
  .string()
  .trim()
  .max(2048)
  .url('Enter a full link, e.g. https://entri.app/course')
  .refine((u) => /^https?:\/\//i.test(u), 'The link must start with http or https');

const fields = {
  name: z.string().trim().min(2).max(80),
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,58}[a-z0-9]$/, 'Use lowercase letters, numbers and hyphens'),
  description: z.string().trim().max(1000).transform((v) => v || null).nullable(),
  entriUrl: z.union([url, z.literal('').transform(() => null), z.null()]),
};

/** POST /api/admin/courses. The slug defaults to one made from the name. */
export const createCourseSchema = z.object({
  name: fields.name,
  slug: fields.slug.optional(),
  description: fields.description.optional(),
  entriUrl: fields.entriUrl.optional(),
});

/** PATCH /api/admin/courses/[courseId] */
export const updateCourseSchema = z.object(fields).partial();

export type CreateCourseDto = z.infer<typeof createCourseSchema>;
export type UpdateCourseDto = z.infer<typeof updateCourseSchema>;
