import { z } from 'zod';
import { isReservedSlug } from '@/lib/reserved-slugs';
import { HUB_CHECK_KEYS } from '@/lib/hub-checks';

/** Words that would read as a platform page at /u/<handle>, on top of the reserved project slugs. */
const RESERVED_HANDLES = new Set(['u', 'me', 'new', 'courses', 'course', 'projects', 'settings', 'entri', 'mentor', 'mentors']);

export const HANDLE_RULE = 'Use 3–30 lowercase letters, numbers and hyphens, starting and ending with a letter or number';

export const handleSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/, HANDLE_RULE)
  .refine((h) => !isReservedSlug(h) && !RESERVED_HANDLES.has(h), 'That address is reserved. Pick another.');

/** Empty strings clear the field. */
const optionalText = (max: number) =>
  z.string().trim().max(max).transform((v) => v || null).nullable().optional();

/** PUT /api/auth/profile. Omitted fields stay as they are. */
export const updateProfileSchema = z
  .object({
    name: optionalText(80),
    handle: z.union([handleSchema, z.literal('').transform(() => null), z.null()]).optional(),
    bio: optionalText(280),
    publicProfile: z.boolean().optional(),
    showCourse: z.boolean().optional(),
    mentorNameConsent: z.boolean().optional(),
  })
  .strict();

/** POST /api/cohorts/[cohortId]/projects/[projectId]/review */
export const reviewDecisionSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('verify'), checks: z.array(z.enum(HUB_CHECK_KEYS)).max(HUB_CHECK_KEYS.length), note: z.string().trim().max(1000).optional() }),
  z.object({ decision: z.literal('changes'), checks: z.array(z.enum(HUB_CHECK_KEYS)).max(HUB_CHECK_KEYS.length), note: z.string().trim().min(1, 'Write a note for the learner').max(1000) }),
]);

export type UpdateProfileDto = z.infer<typeof updateProfileSchema>;
export type ReviewDecisionDto = z.infer<typeof reviewDecisionSchema>;
