import { projectRepository, type IProjectRepository, type ProjectWithLiveDeployment } from '@/repositories/project.repository';
import { userRepository, type IUserRepository } from '@/repositories/user.repository';
import { dockerOps, type IDockerOps } from '@/lib/docker-ops';
import { NotFoundError, QuotaExceededError, ValidationError } from '@/lib/errors';
import { clearProxyCache } from '@/lib/proxy-cache';
import { startsPrivate, type CreateProjectDto, type UpdateProjectDto } from '@/types/project.types';
import type { Project } from '@prisma/client';
import { cohortService, type CohortService } from '@/services/cohort/cohort.service';

export class ProjectService {
  constructor(
    private readonly projectRepo: IProjectRepository,
    private readonly docker: IDockerOps,
    private readonly userRepo: IUserRepository,
    private readonly cohorts: Pick<CohortService, 'cohortForNewProject'>,
  ) {}

  async getById(id: string, userId: string): Promise<Project> {
    const project = await this.projectRepo.findById(id);
    if (!project) {
      throw new NotFoundError('Project');
    }
    if (project.userId !== userId) {
      throw new NotFoundError('Project');
    }
    return project;
  }

  async getByIdWithDeployments(
    id: string,
    userId: string
  ): Promise<ProjectWithLiveDeployment> {
    const project = await this.projectRepo.findByIdWithDeployments(id);
    if (!project) {
      throw new NotFoundError('Project');
    }
    if (project.userId !== userId) {
      throw new NotFoundError('Project');
    }
    return project;
  }

  async listByUser(userId: string): Promise<ProjectWithLiveDeployment[]> {
    return this.projectRepo.findByUserId(userId);
  }

  async create(userId: string, dto: CreateProjectDto): Promise<Project> {
    const user = await this.userRepo.findById(userId);
    if (!user) throw new NotFoundError('User');

    // Every way of creating a project (dashboard, upload, CLI) comes through here.
    const cohortId = await this.cohorts.cohortForNewProject(userId);
    const project = await this.projectRepo.create(
      userId,
      { ...dto, isPrivate: startsPrivate(dto.type), cohortId },
      user.projectQuota,
    );
    if (!project) {
      throw new QuotaExceededError(
        `You have reached your project limit of ${user.projectQuota}. Contact an admin to increase your quota.`
      );
    }
    return project;
  }

  async update(id: string, userId: string, dto: UpdateProjectDto): Promise<Project> {
    const project = await this.getById(id, userId);
    // It runs the shared WordPress image, which serves nothing else.
    if (project.source === 'TEMPLATE' && dto.type !== undefined && dto.type !== project.type) {
      throw new ValidationError('A one-click WordPress site stays WordPress. Create a new project for another framework.');
    }
    const becomesWordPress = dto.type !== undefined && dto.type !== project.type && startsPrivate(dto.type);
    const updated = await this.projectRepo.update(id, becomesWordPress ? { ...dto, isPrivate: true } : dto);
    clearProxyCache(); // the private flag may have changed
    return updated;
  }

  /** Deletes only the DB record — no docker/static cleanup. Use for aborting a project that was
   *  never fully initialised (e.g. upload failed before any files or containers were created). */
  async deleteById(id: string): Promise<void> {
    await this.projectRepo.delete(id);
  }

  async delete(id: string, userId: string): Promise<void> {
    const project = await this.getById(id, userId);
    await this.docker.removeProjectResources(project.slug);
    await this.projectRepo.delete(id);
    clearProxyCache();
  }
}

export const projectService = new ProjectService(projectRepository, dockerOps, userRepository, cohortService);
