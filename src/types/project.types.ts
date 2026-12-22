/**
 * Project domain types (PRD-aligned).
 */

export type SourceType = 'GITHUB' | 'GITLAB' | 'UPLOAD' | 'TEMPLATE';

/** A site's open Down incident, as the health check records it on the project. */
export interface DownIncident {
  unhealthySince: Date;
  /** When the down alert went out; at or after unhealthySince only if it went out for this incident. */
  healthAlertedAt: Date | null;
}

/** Mirrors the Prisma enum; the one list the forms, filters and validators share. */
export const PROJECT_TYPES = ['STATIC', 'NODEJS', 'NEXTJS', 'DJANGO', 'REACT', 'FASTAPI', 'FLASK', 'VUE', 'SVELTE', 'GO', 'RUST', 'JAVA', 'WORDPRESS'] as const;

export type ProjectType = (typeof PROJECT_TYPES)[number];

/**
 * A fresh WordPress site hands admin to whoever opens its install wizard
 * first, so it starts behind the private-URL gate. The owner installs it,
 * then makes it public.
 */
export function startsPrivate(type: ProjectType | undefined): boolean {
  return type === 'WORDPRESS';
}

export interface CreateProjectDto {
  name: string;
  description?: string;
  source: SourceType;
  githubUrl?: string;
  type?: ProjectType;
  branch?: string;
  useStaticHosting?: boolean;
  isPrivate?: boolean;
}

export interface UpdateProjectDto {
  name?: string;
  description?: string | null;
  type?: ProjectType;
  branch?: string;
  isPrivate?: boolean;
  useStaticHosting?: boolean;
  analytics?: 'off' | 'server' | 'full';
  analyticsGoals?: string[];
}

export interface ProjectWithLatestDeployment {
  id: string;
  name: string;
  slug: string;
  source: SourceType;
  githubUrl: string | null;
  type: ProjectType;
  userId: string;
  createdAt: Date;
  updatedAt: Date;
  deployments?: Array<{
    id: string;
    status: string;
    subdomain: string | null;
    createdAt: Date;
  }>;
}
