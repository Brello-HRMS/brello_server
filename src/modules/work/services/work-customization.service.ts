import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { Status } from '../../../common/enums';
import { WorkProject } from '../entities/work-project.entity';
import { WorkTask } from '../entities/work-task.entity';
import { WorkTaskTemplate } from '../entities/work-task-template.entity';
import {
  WorkUserPreference,
  type WorkUserPrefs,
} from '../entities/work-user-preference.entity';
import {
  UpdateWorkCustomizationDto,
  WorkUserPreferencesDto,
} from '../dto/work.dto';
import {
  projectPriorities,
  projectTypes,
  validatePriorities,
  validateTabSettings,
  validateTypes,
  type WorkTabSettings,
} from '../utils/work-schema';

const PREF_KEYS: Array<keyof WorkUserPrefs> = [
  'card_fields',
  'board_group',
  'list_group',
  'list_sort',
  'list_columns',
  'default_tab',
];

/**
 * Project-wide customization (task types, priorities, tabs) and each
 * person's own layout per project.
 */
@Injectable()
export class WorkCustomizationService {
  constructor(
    @InjectRepository(WorkProject)
    private readonly projectRepo: Repository<WorkProject>,
    @InjectRepository(WorkTask)
    private readonly taskRepo: Repository<WorkTask>,
    @InjectRepository(WorkTaskTemplate)
    private readonly templateRepo: Repository<WorkTaskTemplate>,
    @InjectRepository(WorkUserPreference)
    private readonly prefRepo: Repository<WorkUserPreference>,
    private readonly dataSource: DataSource,
  ) {}

  /**
   * Replaces the project's types, priorities and/or tab settings. A type or
   * priority that is dropped while tasks or templates still use it must be
   * mapped to a kept one in *_replacements; everything moves in one
   * transaction with the new lists.
   */
  async updateCustomization(
    user: LoggedInUser,
    projectId: string,
    dto: UpdateWorkCustomizationDto,
  ) {
    const project = await this.findProject(user, projectId);

    const typeMoves = new Map<string, string>();
    const priorityMoves = new Map<string, string>();
    let nextTypes = project.task_types;
    let nextPriorities = project.priorities;
    let nextTabs = project.tab_settings;

    if (dto.task_types) {
      const types = validateTypes(dto.task_types);
      const kept = new Set(types.map((t) => t.key));
      const usable = new Set(
        types
          .filter((t) => !t.archived && t.key !== 'SUB_ITEM')
          .map((t) => t.key),
      );
      for (const removed of projectTypes(project).filter(
        (t) => !kept.has(t.key),
      )) {
        const target = dto.type_replacements?.[removed.key];
        if (target) {
          if (!usable.has(target)) {
            throw new BadRequestException(
              `Move "${removed.label}" items to a type that is kept and not archived.`,
            );
          }
          typeMoves.set(removed.key, target);
        } else if (await this.isTypeUsed(user, projectId, removed.key)) {
          throw new BadRequestException(
            `Items still use the "${removed.label}" type. Choose a type to move them to.`,
          );
        }
      }
      nextTypes = types;
    }

    if (dto.priorities) {
      const priorities = validatePriorities(dto.priorities);
      const kept = new Set(priorities.map((p) => p.key));
      for (const removed of projectPriorities(project).filter(
        (p) => !kept.has(p.key),
      )) {
        const target = dto.priority_replacements?.[removed.key];
        if (target) {
          if (!kept.has(target)) {
            throw new BadRequestException(
              `Move "${removed.label}" items to a priority that is kept.`,
            );
          }
          priorityMoves.set(removed.key, target);
        } else if (await this.isPriorityUsed(user, projectId, removed.key)) {
          throw new BadRequestException(
            `Items still use the "${removed.label}" priority. Choose one to move them to.`,
          );
        }
      }
      nextPriorities = priorities;
    }

    if (dto.tab_settings) {
      nextTabs = validateTabSettings(dto.tab_settings as WorkTabSettings);
    }

    await this.dataSource.transaction(async (em) => {
      const scope = {
        project_id: projectId,
        organization_id: user.organizationId,
      };
      for (const [from, to] of typeMoves) {
        await em.update(
          WorkTask,
          { ...scope, task_type: from },
          { task_type: to },
        );
        await em.update(
          WorkTaskTemplate,
          { ...scope, task_type: from },
          { task_type: to },
        );
      }
      for (const [from, to] of priorityMoves) {
        await em.update(
          WorkTask,
          { ...scope, priority: from },
          { priority: to },
        );
        await em.update(
          WorkTaskTemplate,
          { ...scope, priority: from },
          { priority: to },
        );
      }
      await em.update(
        WorkProject,
        { id: project.id },
        {
          task_types: nextTypes,
          priorities: nextPriorities,
          tab_settings: nextTabs,
          modified_by: user.userId,
          modified_at: new Date(),
        },
      );
    });

    return {
      project: await this.findProject(user, projectId),
      moved_types: Object.fromEntries(typeMoves),
      moved_priorities: Object.fromEntries(priorityMoves),
    };
  }

  /** How many active tasks use each type and priority (for the settings UI). */
  async usage(user: LoggedInUser, projectId: string) {
    await this.findProject(user, projectId);
    const rows = await this.taskRepo
      .createQueryBuilder('t')
      .select('t.task_type', 'task_type')
      .addSelect('t.priority', 'priority')
      .addSelect('COUNT(*)', 'count')
      .where('t.project_id = :projectId', { projectId })
      .andWhere('t.organization_id = :org', { org: user.organizationId })
      .andWhere('t.status = :status', { status: Status.ACTIVE })
      .groupBy('t.task_type')
      .addGroupBy('t.priority')
      .getRawMany<{ task_type: string; priority: string; count: string }>();
    const types: Record<string, number> = {};
    const priorities: Record<string, number> = {};
    for (const r of rows) {
      const n = Number(r.count);
      types[r.task_type] = (types[r.task_type] ?? 0) + n;
      priorities[r.priority] = (priorities[r.priority] ?? 0) + n;
    }
    return { types, priorities };
  }

  // ─── Personal layout ───────────────────────────────────────────────────────

  async getPreferences(
    user: LoggedInUser,
    projectId: string,
  ): Promise<WorkUserPrefs> {
    await this.findProject(user, projectId);
    const row = await this.prefRepo.findOne({
      where: { user_id: user.userId, project_id: projectId },
    });
    return row?.prefs ?? {};
  }

  /** Merges the sent keys into the stored layout; null removes a key. */
  async savePreferences(
    user: LoggedInUser,
    projectId: string,
    dto: WorkUserPreferencesDto,
  ): Promise<WorkUserPrefs> {
    await this.findProject(user, projectId);
    const row =
      (await this.prefRepo.findOne({
        where: { user_id: user.userId, project_id: projectId },
      })) ??
      this.prefRepo.create({
        user_id: user.userId,
        project_id: projectId,
        prefs: {},
        organization_id: user.organizationId,
        enterprise_id: user.enterpriseId,
        status: Status.ACTIVE,
      });
    const prefs: Record<string, unknown> = { ...row.prefs };
    for (const key of PREF_KEYS) {
      const value = dto[key];
      if (value === undefined) continue;
      if (value === null) delete prefs[key];
      else prefs[key] = value;
    }
    row.prefs = prefs as WorkUserPrefs;
    await this.prefRepo.save(row);
    return row.prefs;
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /** Active tasks or templates still on this type */
  private async isTypeUsed(user: LoggedInUser, projectId: string, key: string) {
    const where = {
      project_id: projectId,
      organization_id: user.organizationId,
      task_type: key,
      status: Status.ACTIVE,
    };
    return (
      (await this.taskRepo.exists({ where })) ||
      (await this.templateRepo.exists({ where }))
    );
  }

  private async isPriorityUsed(
    user: LoggedInUser,
    projectId: string,
    key: string,
  ) {
    const where = {
      project_id: projectId,
      organization_id: user.organizationId,
      priority: key,
      status: Status.ACTIVE,
    };
    return (
      (await this.taskRepo.exists({ where })) ||
      (await this.templateRepo.exists({ where }))
    );
  }

  private async findProject(user: LoggedInUser, projectId: string) {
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
