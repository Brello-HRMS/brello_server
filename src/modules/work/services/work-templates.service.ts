import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { Status } from '../../../common/enums';
import { WorkProject } from '../entities/work-project.entity';
import { WorkTask } from '../entities/work-task.entity';
import { WorkTaskTemplate } from '../entities/work-task-template.entity';
import {
  CreateTaskTemplateDto,
  SaveTaskAsTemplateDto,
  UpdateTaskTemplateDto,
} from '../dto/work.dto';

import {
  assertPriority,
  assertTaskType,
  defaultPriorityKey,
  defaultTypeKey,
  projectTypes,
} from '../utils/work-schema';

const cleanList = (items: string[] | undefined) =>
  (items ?? []).map((i) => i.trim()).filter(Boolean);

/**
 * Task templates: reusable presets (title, description, type, priority,
 * points, labels and sub-item titles) shared by everyone in a project.
 * Creating a task from one is handled by WorkService.createTask(template_id).
 */
@Injectable()
export class WorkTemplatesService {
  constructor(
    @InjectRepository(WorkTaskTemplate)
    private readonly templateRepo: Repository<WorkTaskTemplate>,
    @InjectRepository(WorkProject)
    private readonly projectRepo: Repository<WorkProject>,
    @InjectRepository(WorkTask)
    private readonly taskRepo: Repository<WorkTask>,
  ) {}

  async listTemplates(user: LoggedInUser, projectId: string) {
    await this.assertProject(user, projectId);
    return this.templateRepo.find({
      where: {
        project_id: projectId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
      order: { name: 'ASC' },
    });
  }

  async createTemplate(
    user: LoggedInUser,
    projectId: string,
    dto: CreateTaskTemplateDto,
  ) {
    const project = await this.assertProject(user, projectId);
    const taskType = dto.task_type ?? defaultTypeKey(project);
    const priority = dto.priority ?? defaultPriorityKey(project);
    assertTaskType(project, taskType);
    assertPriority(project, priority);
    return this.templateRepo.save(
      this.templateRepo.create({
        project_id: projectId,
        owner_id: user.userId,
        name: dto.name.trim(),
        title: dto.title.trim(),
        description: dto.description ?? '',
        task_type: taskType,
        priority,
        story_points: dto.story_points ?? null,
        labels: cleanList(dto.labels),
        sub_items: cleanList(dto.sub_items),
        organization_id: user.organizationId,
        enterprise_id: user.enterpriseId,
        status: Status.ACTIVE,
      }),
    );
  }

  /** Builds a template from a task as it is now, sub-items included. */
  async saveTaskAsTemplate(
    user: LoggedInUser,
    taskId: string,
    dto: SaveTaskAsTemplateDto,
  ) {
    const task = await this.taskRepo.findOne({
      where: {
        id: taskId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!task) throw new NotFoundException('Task not found.');
    const subItems = await this.taskRepo.find({
      where: {
        parent_task_id: task.id,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
      order: { created_at: 'ASC' },
    });
    const project = await this.assertProject(user, task.project_id);
    const usableTypes = new Set(
      projectTypes(project)
        .filter((t) => !t.archived && t.key !== 'SUB_ITEM')
        .map((t) => t.key),
    );
    return this.createTemplate(user, task.project_id, {
      name: dto.name,
      title: task.title,
      description: task.description ?? '',
      // Sub-items and archived types fall back to the project's default type
      task_type: usableTypes.has(task.task_type) ? task.task_type : undefined,
      priority: task.priority,
      story_points: task.story_points,
      labels: task.labels ?? [],
      sub_items: subItems.map((s) => s.title),
    });
  }

  async updateTemplate(
    user: LoggedInUser,
    templateId: string,
    dto: UpdateTaskTemplateDto,
  ) {
    const t = await this.findTemplate(user, templateId);
    if (dto.task_type !== undefined || dto.priority !== undefined) {
      const project = await this.assertProject(user, t.project_id);
      if (dto.task_type !== undefined) {
        assertTaskType(project, dto.task_type, t.task_type);
      }
      if (dto.priority !== undefined) assertPriority(project, dto.priority);
    }
    if (dto.name !== undefined) t.name = dto.name.trim();
    if (dto.title !== undefined) t.title = dto.title.trim();
    if (dto.description !== undefined) t.description = dto.description;
    if (dto.task_type !== undefined) t.task_type = dto.task_type;
    if (dto.priority !== undefined) t.priority = dto.priority;
    if (dto.story_points !== undefined) t.story_points = dto.story_points;
    if (dto.labels !== undefined) t.labels = cleanList(dto.labels);
    if (dto.sub_items !== undefined) t.sub_items = cleanList(dto.sub_items);
    t.modified_by = user.userId;
    return this.templateRepo.save(t);
  }

  async deleteTemplate(user: LoggedInUser, templateId: string) {
    const t = await this.findTemplate(user, templateId);
    t.status = Status.DELETED;
    t.deleted_by = user.userId;
    t.deleted_at = new Date();
    await this.templateRepo.save(t);
    return { deleted: true };
  }

  private async findTemplate(user: LoggedInUser, templateId: string) {
    const t = await this.templateRepo.findOne({
      where: {
        id: templateId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!t) throw new NotFoundException('Template not found.');
    return t;
  }

  private async assertProject(user: LoggedInUser, projectId: string) {
    const project = await this.projectRepo.findOne({
      where: {
        id: projectId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!project) throw new NotFoundException('Project not found.');
    return project;
  }
}
