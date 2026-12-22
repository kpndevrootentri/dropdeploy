import { z } from 'zod';
import { parseSafeRepoUrl, hostMatchesSource } from '@/lib/git-url';
import { PROJECT_TYPES } from '@/types/project.types';

const projectNameSchema = z
  .string()
  .min(3, 'Name must be at least 3 characters')
  .max(50, 'Name must be at most 50 characters');

export const uploadProjectSchema = z.object({
  name: projectNameSchema.regex(/^[a-zA-Z0-9 _-]+$/, 'Only letters, numbers, spaces, hyphens, and underscores are allowed'),
});

// A git ref name we are willing to pass to `git clone -b` / `git checkout`.
// Disallows a leading "-" (option injection), whitespace, and ".." sequences.
const branchSchema = z
  .string()
  .min(1, 'Enter a branch name')
  .max(100, 'Branch name must be at most 100 characters')
  .regex(/^(?!-)(?!.*\.\.)[^\s~^:?*\\[]+$/, 'Invalid branch name');

export const createProjectSchema = z
  .object({
    name: projectNameSchema,
    description: z.string().max(500, 'Description must be at most 500 characters').optional(),
    source: z.enum(['GITHUB', 'GITLAB']),
    githubUrl: z.string(),
    type: z.enum(PROJECT_TYPES).optional(),
    branch: branchSchema.optional(),
    useStaticHosting: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    let host: string;
    try {
      host = parseSafeRepoUrl(data.githubUrl).host;
    } catch (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['githubUrl'],
        message: err instanceof Error ? err.message : 'Invalid repository URL',
      });
      return;
    }
    if (!hostMatchesSource(host, data.source)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['githubUrl'],
        message: `Repository host (${host}) does not match the selected source (${data.source})`,
      });
    }
  });

/** A one-click WordPress site: a name, no repository. It runs the shared WordPress image. */
export const oneClickProjectSchema = z.object({
  name: projectNameSchema,
  description: z.string().max(500, 'Description must be at most 500 characters').optional(),
  source: z.literal('TEMPLATE'),
  type: z.literal('WORDPRESS'),
});

/** off: record nothing; server: proxy-side counts only; full: those plus the page script. */
export const ANALYTICS_MODES = ['off', 'server', 'full'] as const;

export const updateProjectSchema = z.object({
  name: projectNameSchema.optional(),
  description: z.string().max(500, 'Description must be at most 500 characters').optional().nullable(),
  type: z.enum(['STATIC', 'NODEJS', 'NEXTJS', 'DJANGO', 'REACT', 'FASTAPI', 'FLASK', 'VUE', 'SVELTE', 'GO', 'RUST', 'JAVA', 'WORDPRESS']).optional(),
  branch: branchSchema.optional(),
  isPrivate: z.boolean().optional(),
  useStaticHosting: z.boolean().optional(),
  autoDeploy: z.boolean().optional(),
  analytics: z.enum(ANALYTICS_MODES).optional(),
});

export type CreateProjectDto = z.infer<typeof createProjectSchema>;
export type UpdateProjectDto = z.infer<typeof updateProjectSchema>;
