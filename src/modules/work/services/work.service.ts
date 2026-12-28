import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { In, Repository } from 'typeorm';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { Status } from '../../../common/enums';
import { User } from '../../user/entities/user.entity';
import { Project } from '../../project/entities/project.entity';
import { WorkProject } from '../entities/work-project.entity';
import { WorkWorkflowStatus } from '../entities/work-workflow-status.entity';
import { WorkCustomFieldDefinition } from '../entities/work-custom-field.entity';
import { WorkTask } from '../entities/work-task.entity';
import { WorkTaskActivity } from '../entities/work-task-activity.entity';
import { WorkTaskComment } from '../entities/work-task-comment.entity';
import { WorkTaskTemplate } from '../entities/work-task-template.entity';
import { automationContextFor, WorkExtrasService } from './work-extras.service';
import {
  WorkNotificationService,
  type WorkTaskChanges,
} from './work-notification.service';
import { extractMentionedUserIds } from '../utils/work-mentions';
import {
  assertPriority,
  assertTaskType,
  defaultPriorityKey,
  defaultTypeKey,
} from '../utils/work-schema';
import {
  allocateTaskKey,
  firstFreePrefix,
  KEY_PREFIX_HINT,
  KEY_PREFIX_RE,
  normalizePrefix,
  parseTaskKey,
  suggestKeyPrefix,
} from '../utils/work-key';
import {
  AddWorkCommentDto,
  BulkDeleteWorkTasksDto,
  BulkUpdateWorkTasksDto,
  CreateCustomFieldDto,
  CreateWorkProjectDto,
  CreateWorkStatusDto,
  CreateWorkTaskDto,
  UpdateWorkCommentDto,
  UpdateWorkProjectDto,
  UpdateWorkStatusDto,
  UpdateWorkTaskDto,
  WorkRecurrenceDto,
} from '../dto/work.dto';
import {
  addDaysIso,
  nextOccurrence,
  normaliseRecurrence,
  type WorkRecurrence,
} from '../utils/recurrence';
import { utcToday } from './work-burndown.service';

const DEFAULT_STATUSES: Array<{
  name: string;
  category: 'TODO' | 'IN_PROGRESS' | 'DONE' | 'BLOCKED';
  color: string;
  position: number;
  is_default: boolean;
}> = [
  {
    name: 'Backlog',
    category: 'TODO',
    color: '#64748b',
    position: 0,
    is_default: false,
  },
  {
    name: 'Todo',
    category: 'TODO',
    color: '#6366f1',
    position: 1,
    is_default: true,
  },
  {
    name: 'In Progress',
    category: 'IN_PROGRESS',
    color: '#f59e0b',
    position: 2,
    is_default: false,
  },
  {
    name: 'In Review',
    category: 'IN_PROGRESS',
    color: '#8b5cf6',
    position: 3,
    is_default: false,
  },
  {
    name: 'Done',
    category: 'DONE',
    color: '#10b981',
    position: 4,
    is_default: false,
  },
];

const PREVIEW_LENGTH = 140;

/** The title, priority and due date changes an update made, if any. */
export function changedFields(
  before: Pick<WorkTask, 'title' | 'priority' | 'due_date'>,
  after: Pick<WorkTask, 'title' | 'priority' | 'due_date'>,
): WorkTaskChanges | null {
  const day = (d: string | null | undefined) => (d ? d.slice(0, 10) : null);
  const changes: WorkTaskChanges = {};
  if (before.title !== after.title) {
    changes.title = { from: before.title, to: after.title };
  }
  if (before.priority !== after.priority) {
    changes.priority = { from: before.priority, to: after.priority };
  }
  if (day(before.due_date) !== day(after.due_date)) {
    changes.due_date = { from: day(before.due_date), to: day(after.due_date) };
  }
  return Object.keys(changes).length ? changes : null;
}

/** First few words of a Markdown description as plain text, for board cards. */
export function previewText(markdown: string | null | undefined): string {
  if (!markdown) return '';
  const text = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/@\[([^\]]+)\]\(user:[^)]+\)/g, '@$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_~`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > PREVIEW_LENGTH
    ? `${text.slice(0, PREVIEW_LENGTH - 1).trimEnd()}…`
    : text;
}

@Injectable()
export class WorkService {
  constructor(
    @InjectRepository(WorkProject)
    private readonly projectRepo: Repository<WorkProject>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(WorkWorkflowStatus)
    private readonly statusRepo: Repository<WorkWorkflowStatus>,
    @InjectRepository(WorkCustomFieldDefinition)
    private readonly fieldRepo: Repository<WorkCustomFieldDefinition>,
    @InjectRepository(WorkTask)
    private readonly taskRepo: Repository<WorkTask>,
    @InjectRepository(WorkTaskActivity)
    private readonly activityRepo: Repository<WorkTaskActivity>,
    @InjectRepository(WorkTaskComment)
    private readonly commentRepo: Repository<WorkTaskComment>,
    @Optional() private readonly extrasService?: WorkExtrasService,
    @Optional() private readonly notifier?: WorkNotificationService,
    /** Client projects (read only), for the timesheet link in project settings */
    @Optional()
    @InjectRepository(Project)
    private readonly clientProjectRepo?: Repository<Project>,
    @Optional()
    @InjectRepository(WorkTaskTemplate)
    private readonly templateRepo?: Repository<WorkTaskTemplate>,
  ) {}

  private async assertProject(user: LoggedInUser, projectId: string) {
    const project = await this.projectRepo.findOne({
      where: {
        id: projectId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!project) {
      throw new NotFoundException('Project not found.');
    }
    return project;
  }

  private async ensureDefaultStatuses(user: LoggedInUser, projectId: string) {
    const existing = await this.statusRepo.find({
      where: {
        project_id: projectId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
      order: { position: 'ASC' },
    });
    if (existing.length > 0) return existing;

    const seeded = DEFAULT_STATUSES.map((s) =>
      this.statusRepo.create({
        ...s,
        project_id: projectId,
        organization_id: user.organizationId,
        enterprise_id: user.enterpriseId,
        status: Status.ACTIVE,
      }),
    );
    return this.statusRepo.save(seeded);
  }

  private notifyActor(user: LoggedInUser) {
    return { organizationId: user.organizationId, actorId: user.userId };
  }

  private async logActivity(
    user: LoggedInUser,
    taskId: string,
    action: string,
    fieldName?: string | null,
    oldValue?: string | null,
    newValue?: string | null,
  ) {
    await this.activityRepo.save(
      this.activityRepo.create({
        task_id: taskId,
        actor_id: user.userId,
        action,
        field_name: fieldName ?? null,
        old_value: oldValue ?? null,
        new_value: newValue ?? null,
        organization_id: user.organizationId,
        enterprise_id: user.enterpriseId,
        status: Status.ACTIVE,
      }),
    );
  }

  private validateCustomValues(
    fields: WorkCustomFieldDefinition[],
    values: Record<string, unknown>,
    isCreate: boolean,
  ) {
    for (const field of fields) {
      const val = values[field.key];
      if (
        isCreate &&
        field.is_required &&
        (val === undefined || val === null || val === '')
      ) {
        throw new BadRequestException(
          `Custom parameter "${field.label}" is required.`,
        );
      }
      if (val === undefined || val === null || val === '') continue;

      if (field.field_type === 'NUMBER' && typeof val !== 'number') {
        if (Number.isNaN(Number(val))) {
          throw new BadRequestException(
            `Custom parameter "${field.label}" must be a number.`,
          );
        }
      }
      if (
        field.field_type === 'SELECT' &&
        field.options.length > 0 &&
        !field.options.some(
          (o) =>
            o.value ===
            (typeof val === 'object'
              ? JSON.stringify(val)
              : String(val as string | number | boolean)),
        )
      ) {
        throw new BadRequestException(`Invalid option for "${field.label}".`);
      }
    }
  }

  async listProjects(user: LoggedInUser) {
    const projects = await this.projectRepo.find({
      where: { organization_id: user.organizationId, status: Status.ACTIVE },
      order: { created_at: 'DESC' },
    });
    // Counted in the database, not by loading every task id
    const rows = await this.taskRepo
      .createQueryBuilder('t')
      .select('t.project_id', 'project_id')
      .addSelect('COUNT(*)', 'count')
      .addSelect(`COUNT(*) FILTER (WHERE s.category = 'DONE')`, 'done')
      .addSelect(
        `COUNT(*) FILTER (WHERE s.category IS DISTINCT FROM 'DONE' AND t.due_date < :today)`,
        'overdue',
      )
      .leftJoin(WorkWorkflowStatus, 's', 's.id = t.status_id')
      .where('t.organization_id = :org', { org: user.organizationId })
      .andWhere('t.status = :active', { active: Status.ACTIVE })
      .andWhere('t.parent_task_id IS NULL')
      .setParameter('today', utcToday())
      .groupBy('t.project_id')
      .getRawMany<{
        project_id: string;
        count: string;
        done?: string;
        overdue?: string;
      }>();
    const counts = new Map(rows.map((r) => [r.project_id, r]));
    return projects.map((p) => {
      const row = counts.get(p.id);
      return {
        id: p.id,
        name: p.name,
        key_prefix: p.key_prefix,
        description: p.description,
        color: p.color,
        health_status: p.health_status,
        inbound_email_token: p.inbound_email_token,
        sprints_enabled: p.sprints_enabled ?? true,
        client_project_id: p.client_project_id ?? null,
        task_types: p.task_types ?? null,
        priorities: p.priorities ?? null,
        updated_at: p.updated_at,
        task_count: Number(row?.count ?? 0),
        done_count: Number(row?.done ?? 0),
        overdue_count: Number(row?.overdue ?? 0),
      };
    });
  }

  async createProject(user: LoggedInUser, dto: CreateWorkProjectDto) {
    const taken = await this.takenPrefixes(user);
    let keyPrefix: string;
    if (dto.key_prefix) {
      keyPrefix = normalizePrefix(dto.key_prefix);
      this.assertPrefixFree(keyPrefix, taken);
    } else {
      // No key given: derive one from the name and step past any in use
      keyPrefix = firstFreePrefix(suggestKeyPrefix(dto.name), taken);
    }

    const project = await this.projectRepo.save(
      this.projectRepo.create({
        name: dto.name.trim(),
        key_prefix: keyPrefix,
        description: dto.description ?? '',
        color: dto.color ?? '#6d28d9',
        owner_id: user.userId,
        health_status: 'ON_TRACK',
        task_seq: 0,
        inbound_email_token: randomBytes(12).toString('hex'),
        sprints_enabled: dto.sprints_enabled ?? true,
        organization_id: user.organizationId,
        enterprise_id: user.enterpriseId,
        status: Status.ACTIVE,
      }),
    );

    await this.ensureDefaultStatuses(user, project.id);
    return project;
  }

  async updateProject(
    user: LoggedInUser,
    projectId: string,
    dto: UpdateWorkProjectDto,
  ) {
    const project = await this.assertProject(user, projectId);
    if (dto.owner_id !== undefined && dto.owner_id !== project.owner_id) {
      const owner = await this.userRepo.findOne({
        where: {
          id: dto.owner_id,
          organization_id: user.organizationId,
          status: Status.ACTIVE,
        },
      });
      if (!owner) {
        throw new BadRequestException(
          'Owner must be an active member of this organisation.',
        );
      }
      project.owner_id = dto.owner_id;
    }
    if (dto.name !== undefined) project.name = dto.name.trim();
    if (
      dto.key_prefix !== undefined &&
      normalizePrefix(dto.key_prefix) !== project.key_prefix
    ) {
      return this.renameKeyPrefix(user, project, dto);
    }
    if (dto.description !== undefined) project.description = dto.description;
    if (dto.color !== undefined) project.color = dto.color;
    if (dto.health_status !== undefined)
      project.health_status = dto.health_status;
    if (dto.sprints_enabled !== undefined)
      project.sprints_enabled = dto.sprints_enabled;
    if (dto.workload_capacity !== undefined)
      project.workload_capacity = dto.workload_capacity;
    if (dto.client_project_id !== undefined) {
      if (dto.client_project_id) {
        await this.assertClientProject(user, dto.client_project_id);
      }
      project.client_project_id = dto.client_project_id || null;
    }
    project.modified_by = user.userId;
    return this.projectRepo.save(project);
  }

  // ─── Task keys ─────────────────────────────────────────────────────────────

  /**
   * Prefixes other active projects hold, current or former, so every task key
   * (old ones too) points at exactly one project.
   */
  private async takenPrefixes(user: LoggedInUser, exceptProjectId?: string) {
    const projects = await this.projectRepo.find({
      where: { organization_id: user.organizationId, status: Status.ACTIVE },
      select: ['id', 'name', 'key_prefix', 'previous_key_prefixes'],
    });
    const taken = new Map<string, string>();
    for (const p of projects) {
      if (p.id === exceptProjectId) continue;
      taken.set(p.key_prefix.toUpperCase(), p.name);
      for (const old of p.previous_key_prefixes ?? []) {
        if (!taken.has(old)) taken.set(old, p.name);
      }
    }
    return taken;
  }

  private assertPrefixFree(prefix: string, taken: Map<string, string>) {
    if (!KEY_PREFIX_RE.test(prefix)) {
      throw new BadRequestException(KEY_PREFIX_HINT);
    }
    const owner = taken.get(prefix);
    if (owner) {
      throw new ConflictException(
        `The key ${prefix} is already used by "${owner}". Pick another.`,
      );
    }
  }

  /** Whether a key is free, with a free suggestion when it isn't. */
  async checkKeyPrefix(
    user: LoggedInUser,
    rawKey: string,
    exceptProjectId?: string,
  ) {
    const key = normalizePrefix(rawKey ?? '');
    const taken = await this.takenPrefixes(user, exceptProjectId);
    const valid = KEY_PREFIX_RE.test(key);
    const usedBy = taken.get(key) ?? null;
    return {
      key,
      valid,
      available: valid && !usedBy,
      used_by: usedBy,
      suggestion: valid ? firstFreePrefix(key, taken) : null,
    };
  }

  /**
   * Gives the project a new prefix and renames all its task keys in one
   * transaction (WEB-12 → SITE-12). Numbers stay the same, and the old prefix
   * is kept so links with the old keys still open the task.
   */
  private async renameKeyPrefix(
    user: LoggedInUser,
    project: WorkProject,
    dto: UpdateWorkProjectDto,
  ) {
    const next = normalizePrefix(dto.key_prefix as string);
    const taken = await this.takenPrefixes(user, project.id);
    this.assertPrefixFree(next, taken);
    const old = project.key_prefix;
    const previous = [
      ...new Set([...(project.previous_key_prefixes ?? []), old]),
    ].filter((p) => p !== next);

    await this.projectRepo.manager.transaction(async (em) => {
      // Lock the row so a task created mid-rename can't get the old prefix
      await em
        .createQueryBuilder(WorkProject, 'p')
        .setLock('pessimistic_write')
        .where('p.id = :id', { id: project.id })
        .getOne();
      await em.query(
        `UPDATE "work_tasks"
            SET "task_key" = $1 || substr("task_key", length($2) + 1)
          WHERE "project_id" = $3
            AND "organization_id" = $4
            AND "task_key" LIKE $5`,
        [next, old, project.id, user.organizationId, `${old}-%`],
      );
      await em.update(
        WorkProject,
        { id: project.id, organization_id: user.organizationId },
        {
          key_prefix: next,
          previous_key_prefixes: previous,
          modified_by: user.userId,
        },
      );
    });

    // Apply the other fields of the same request
    const rest: UpdateWorkProjectDto = { ...dto, key_prefix: undefined };
    return this.updateProject(user, project.id, rest);
  }

  /**
   * Finds a task by its key ("WEB-12"), also under a project's former prefix.
   * Returns where to open it.
   */
  async findTaskByKey(user: LoggedInUser, rawKey: string) {
    const parsed = parseTaskKey(rawKey ?? '');
    if (!parsed) throw new NotFoundException('Task not found.');
    const matches = await this.projectRepo
      .createQueryBuilder('p')
      .where('p.organization_id = :org', { org: user.organizationId })
      .andWhere('p.status = :active', { active: Status.ACTIVE })
      .andWhere(
        '(p.key_prefix = :prefix OR p.previous_key_prefixes @> :asJson::jsonb)',
        { prefix: parsed.prefix, asJson: JSON.stringify([parsed.prefix]) },
      )
      .getMany();
    // A current prefix wins over a former one
    const project =
      matches.find((p) => p.key_prefix === parsed.prefix) ?? matches[0];
    if (!project) throw new NotFoundException('Task not found.');
    const taskKey = `${project.key_prefix}-${parsed.number}`;
    const task = await this.taskRepo.findOne({
      where: {
        organization_id: user.organizationId,
        project_id: project.id,
        task_key: taskKey,
        status: Status.ACTIVE,
      },
      select: ['id', 'project_id', 'task_key'],
    });
    if (!task) throw new NotFoundException(`${taskKey} was not found.`);
    return {
      id: task.id,
      project_id: task.project_id,
      task_key: task.task_key,
    };
  }

  /** Active client projects of the organisation, for the timesheet link picker. */
  async listClientProjects(user: LoggedInUser) {
    if (!this.clientProjectRepo) return [];
    const rows = await this.clientProjectRepo
      .createQueryBuilder('p')
      .leftJoin('p.client', 'c')
      .select('p.id', 'id')
      .addSelect('p.name', 'name')
      .addSelect('p.project_status', 'project_status')
      .addSelect('c.name', 'client_name')
      .where('p.organization_id = :org', { org: user.organizationId })
      .andWhere('p.status = :active', { active: Status.ACTIVE })
      .orderBy('c.name', 'ASC')
      .addOrderBy('p.name', 'ASC')
      .getRawMany<{
        id: string;
        name: string;
        project_status: string;
        client_name: string | null;
      }>();
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      project_status: r.project_status,
      client_name: r.client_name ?? null,
    }));
  }

  private async assertClientProject(user: LoggedInUser, projectId: string) {
    const found = this.clientProjectRepo
      ? await this.clientProjectRepo.findOne({
          where: {
            id: projectId,
            organization_id: user.organizationId,
            status: Status.ACTIVE,
          },
          select: ['id'],
        })
      : null;
    if (!found) {
      throw new BadRequestException(
        'Pick an active client project from this organisation.',
      );
    }
  }

  /**
   * Soft-deletes the project. Its tasks, statuses and other children are left
   * in place but become unreachable, because every project-scoped read goes
   * through assertProject and getMyFocus skips tasks of inactive projects.
   */
  async deleteProject(user: LoggedInUser, projectId: string) {
    const project = await this.assertProject(user, projectId);
    project.status = Status.DELETED;
    project.inbound_email_token = null;
    project.modified_by = user.userId;
    await this.projectRepo.save(project);
    return { deleted: true };
  }

  async getMyFocus(user: LoggedInUser) {
    const projects = await this.projectRepo.find({
      where: { organization_id: user.organizationId, status: Status.ACTIVE },
      select: ['id'],
    });
    if (projects.length === 0) return [];
    return this.taskRepo.find({
      where: {
        organization_id: user.organizationId,
        assignee_id: user.userId,
        status: Status.ACTIVE,
        project_id: In(projects.map((p) => p.id)),
      },
      order: { due_date: 'ASC', updated_at: 'DESC' },
    });
  }

  async getProjectBoard(user: LoggedInUser, projectId: string) {
    const project = await this.assertProject(user, projectId);
    // Independent reads run together instead of one after another
    const [statuses, customFields, tasks, orgUsers] = await Promise.all([
      this.ensureDefaultStatuses(user, projectId),
      this.fieldRepo.find({
        where: {
          project_id: projectId,
          organization_id: user.organizationId,
          status: Status.ACTIVE,
        },
        order: { position: 'ASC' },
      }),
      this.taskRepo.find({
        where: {
          project_id: projectId,
          organization_id: user.organizationId,
          status: Status.ACTIVE,
        },
        order: { position: 'ASC', created_at: 'DESC' },
      }),
      this.userRepo.find({
        where: { organization_id: user.organizationId, status: Status.ACTIVE },
        take: 50,
      }),
    ]);

    const teamMembers = orgUsers.map((u) => ({
      id: u.id,
      name: `${u.first_name ?? ''} ${u.last_name ?? ''}`.trim() || u.email,
      email: u.email,
    }));

    const commentCounts = await this.countComments(
      user.organizationId,
      tasks.map((t) => t.id),
    );

    // Descriptions can be long Markdown; the task drawer loads them on its own,
    // so cards get a short plain-text preview. Triage items keep theirs, the
    // triage view shows the sender and body.
    const boardTasks = tasks.map((t) => {
      const comment_count = commentCounts.get(t.id) ?? 0;
      if (t.is_triage) return { ...t, comment_count };
      const { description, ...rest } = t;
      return {
        ...rest,
        description_preview: previewText(description),
        comment_count,
      };
    });

    return { project, statuses, customFields, tasks: boardTasks, teamMembers };
  }

  /** Active comments per task, in one grouped query. */
  private async countComments(
    organizationId: string,
    taskIds: string[],
  ): Promise<Map<string, number>> {
    if (!taskIds.length) return new Map();
    const rows = await this.commentRepo
      .createQueryBuilder('c')
      .select('c.task_id', 'task_id')
      .addSelect('COUNT(*)', 'count')
      .where('c.organization_id = :organizationId', { organizationId })
      .andWhere('c.status = :status', { status: Status.ACTIVE })
      .andWhere('c.task_id IN (:...taskIds)', { taskIds })
      .groupBy('c.task_id')
      .getRawMany<{ task_id: string; count: string }>();
    return new Map(rows.map((r) => [r.task_id, Number(r.count)]));
  }

  async createStatus(
    user: LoggedInUser,
    projectId: string,
    dto: CreateWorkStatusDto,
  ) {
    await this.assertProject(user, projectId);
    const existing = await this.ensureDefaultStatuses(user, projectId);
    const nextPos = existing.length;

    const entity = this.statusRepo.create({
      project_id: projectId,
      name: dto.name.trim(),
      category: dto.category ?? 'TODO',
      color: dto.color ?? '#6366f1',
      position: nextPos,
      wip_limit: dto.wip_limit ?? null,
      is_default: false,
      organization_id: user.organizationId,
      enterprise_id: user.enterpriseId,
      status: Status.ACTIVE,
    });
    return this.statusRepo.save(entity);
  }

  async updateStatus(
    user: LoggedInUser,
    statusId: string,
    dto: UpdateWorkStatusDto,
  ) {
    const existing = await this.statusRepo.findOne({
      where: {
        id: statusId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!existing) throw new NotFoundException('Status not found.');

    Object.assign(existing, {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.category !== undefined ? { category: dto.category } : {}),
      ...(dto.color !== undefined ? { color: dto.color } : {}),
      ...(dto.position !== undefined ? { position: dto.position } : {}),
      ...(dto.wip_limit !== undefined ? { wip_limit: dto.wip_limit } : {}),
      ...(dto.allowed_next_status_ids !== undefined
        ? { allowed_next_status_ids: dto.allowed_next_status_ids }
        : {}),
      ...(dto.require_resolution !== undefined
        ? { require_resolution: dto.require_resolution }
        : {}),
    });
    return this.statusRepo.save(existing);
  }

  async deleteStatus(user: LoggedInUser, statusId: string) {
    const existing = await this.statusRepo.findOne({
      where: {
        id: statusId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!existing) throw new NotFoundException('Status not found.');

    const tasksInStatus = await this.taskRepo.count({
      where: {
        status_id: statusId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (tasksInStatus > 0) {
      throw new BadRequestException(
        'Move or delete tasks in this status before deleting it.',
      );
    }

    existing.status = Status.DELETED;
    await this.statusRepo.save(existing);
    return { deleted: true };
  }

  async createCustomField(
    user: LoggedInUser,
    projectId: string,
    dto: CreateCustomFieldDto,
  ) {
    await this.assertProject(user, projectId);
    const existing = await this.fieldRepo.find({
      where: {
        project_id: projectId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    const key = dto.label
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '');

    if (!key) {
      throw new BadRequestException('Invalid field label.');
    }

    const field = this.fieldRepo.create({
      project_id: projectId,
      key,
      label: dto.label.trim(),
      field_type: dto.field_type,
      options: dto.options ?? [],
      is_required: dto.is_required ?? false,
      show_on_card: dto.show_on_card ?? true,
      position: existing.length,
      organization_id: user.organizationId,
      enterprise_id: user.enterpriseId,
      status: Status.ACTIVE,
    });
    return this.fieldRepo.save(field);
  }

  async deleteCustomField(user: LoggedInUser, fieldId: string) {
    const field = await this.fieldRepo.findOne({
      where: {
        id: fieldId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!field) throw new NotFoundException('Custom field not found.');
    field.status = Status.DELETED;
    await this.fieldRepo.save(field);
    return { deleted: true };
  }

  async createTask(
    user: LoggedInUser,
    projectId: string,
    dto: CreateWorkTaskDto,
  ) {
    const project = await this.assertProject(user, projectId);
    const template = dto.template_id
      ? await this.findTemplate(user, projectId, dto.template_id)
      : null;
    const [statuses, fields] = await Promise.all([
      this.ensureDefaultStatuses(user, projectId),
      this.fieldRepo.find({
        where: {
          project_id: projectId,
          organization_id: user.organizationId,
          status: Status.ACTIVE,
        },
      }),
    ]);
    const targetStatus =
      (dto.status_id && statuses.find((s) => s.id === dto.status_id)) ||
      statuses.find((s) => s.is_default) ||
      statuses[0];
    const customValues = dto.custom_values ?? {};
    this.validateCustomValues(fields, customValues, true);

    // Type and priority come from the project's own lists
    const taskType = dto.parent_task_id
      ? 'SUB_ITEM'
      : (dto.task_type ?? template?.task_type ?? defaultTypeKey(project));
    if (!dto.parent_task_id) assertTaskType(project, taskType);
    const priority =
      dto.priority ?? template?.priority ?? defaultPriorityKey(project);
    assertPriority(project, priority);

    // One atomic increment, so two tasks created at once never share a key
    const taskKey = await allocateTaskKey(this.projectRepo, project);

    const task = this.taskRepo.create({
      project_id: projectId,
      task_key: taskKey,
      parent_task_id: dto.parent_task_id ?? null,
      sprint_id: dto.sprint_id ?? null,
      epic_id: dto.epic_id ?? null,
      status_id: targetStatus.id,
      task_type: taskType,
      title: dto.title.trim(),
      description: dto.description ?? template?.description ?? '',
      priority,
      assignee_id: dto.assignee_id ?? null,
      reporter_id: user.userId,
      start_date: dto.start_date ?? null,
      due_date: dto.due_date ?? null,
      story_points:
        dto.story_points !== undefined
          ? dto.story_points
          : (template?.story_points ?? null),
      is_triage: dto.is_triage ?? false,
      position: project.task_seq * 1000,
      is_flagged: false,
      labels: dto.labels ?? template?.labels ?? [],
      custom_values: customValues,
      organization_id: user.organizationId,
      enterprise_id: user.enterpriseId,
      status: Status.ACTIVE,
    });

    const saved = await this.taskRepo.save(task);
    void this.notifier?.taskAssigned(this.notifyActor(user), saved);
    // The history entry and the automations do not depend on each other
    await Promise.all([
      this.logActivity(user, saved.id, 'CREATED', null, null, saved.title),
      this.extrasService?.runTaskCreatedAutomations(
        automationContextFor(user),
        saved,
      ),
    ]);
    if (template && !saved.parent_task_id) {
      for (const subTitle of template.sub_items ?? []) {
        if (!subTitle.trim()) continue;
        await this.createTask(user, projectId, {
          title: subTitle,
          parent_task_id: saved.id,
        });
      }
    }
    return saved;
  }

  private async findTemplate(
    user: LoggedInUser,
    projectId: string,
    templateId: string,
  ) {
    const template = await this.templateRepo?.findOne({
      where: {
        id: templateId,
        project_id: projectId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!template) throw new NotFoundException('Template not found.');
    return template;
  }

  // ─── Watchers ──────────────────────────────────────────────────────────────

  /** Start watching a task yourself. */
  watchTask(user: LoggedInUser, taskId: string) {
    return this.changeWatchers(user, taskId, user.userId, true);
  }

  /** Stop watching a task yourself. */
  unwatchTask(user: LoggedInUser, taskId: string) {
    return this.changeWatchers(user, taskId, user.userId, false);
  }

  /** Add someone else as a watcher; they must be an active org member. */
  async addWatcher(user: LoggedInUser, taskId: string, userId: string) {
    const member = await this.userRepo.findOne({
      where: {
        id: userId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
      select: ['id'],
    });
    if (!member) {
      throw new BadRequestException(
        'Watchers must be active members of this organisation.',
      );
    }
    return this.changeWatchers(user, taskId, userId, true);
  }

  removeWatcher(user: LoggedInUser, taskId: string, userId: string) {
    return this.changeWatchers(user, taskId, userId, false);
  }

  private async changeWatchers(
    user: LoggedInUser,
    taskId: string,
    userId: string,
    watch: boolean,
  ) {
    const task = await this.taskRepo.findOne({
      where: {
        id: taskId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!task) throw new NotFoundException('Task not found.');
    const current = task.watcher_ids ?? [];
    const next = watch
      ? [...new Set([...current, userId])]
      : current.filter((id) => id !== userId);
    if (next.length !== current.length) {
      await this.taskRepo.update(task.id, { watcher_ids: next });
    }
    return { task_id: task.id, watcher_ids: next };
  }

  async getTaskDetail(user: LoggedInUser, taskId: string) {
    const task = await this.taskRepo.findOne({
      where: {
        id: taskId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!task) throw new NotFoundException('Task not found.');

    const [subItems, comments, activities] = await Promise.all([
      this.taskRepo.find({
        where: {
          parent_task_id: task.id,
          organization_id: user.organizationId,
          status: Status.ACTIVE,
        },
        order: { created_at: 'ASC' },
      }),
      this.commentRepo.find({
        where: {
          task_id: task.id,
          organization_id: user.organizationId,
          status: Status.ACTIVE,
        },
        order: { created_at: 'ASC' },
      }),
      this.activityRepo.find({
        where: {
          task_id: task.id,
          organization_id: user.organizationId,
          status: Status.ACTIVE,
        },
        order: { created_at: 'DESC' },
      }),
    ]);

    return { task, subItems, comments, activities };
  }

  async updateTask(user: LoggedInUser, taskId: string, dto: UpdateWorkTaskDto) {
    const task = await this.taskRepo.findOne({
      where: {
        id: taskId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!task) throw new NotFoundException('Task not found.');

    if (dto.custom_values) {
      const fields = await this.fieldRepo.find({
        where: {
          project_id: task.project_id,
          organization_id: user.organizationId,
          status: Status.ACTIVE,
        },
      });
      const merged = { ...task.custom_values, ...dto.custom_values };
      this.validateCustomValues(fields, merged, false);
      task.custom_values = merged;
    }

    if (
      (dto.task_type !== undefined && dto.task_type !== task.task_type) ||
      (dto.priority !== undefined && dto.priority !== task.priority)
    ) {
      const project = await this.projectRepo.findOne({
        where: { id: task.project_id, organization_id: user.organizationId },
      });
      if (!project) throw new NotFoundException('Project not found.');
      if (dto.task_type !== undefined) {
        if (task.task_type === 'SUB_ITEM' && dto.task_type !== 'SUB_ITEM') {
          throw new BadRequestException("A sub-item's type can't be changed.");
        }
        assertTaskType(project, dto.task_type, task.task_type);
      }
      if (dto.priority !== undefined) assertPriority(project, dto.priority);
    }

    const previousStatusId = task.status_id;
    const previousAssigneeId = task.assignee_id;
    const previous = {
      title: task.title,
      priority: task.priority,
      due_date: task.due_date,
    };
    if (dto.status_id && dto.status_id !== task.status_id) {
      const pair = await this.statusRepo.find({
        where: {
          id: In([task.status_id, dto.status_id]),
          status: Status.ACTIVE,
        },
      });
      const currentStatus = pair.find((s) => s.id === task.status_id);
      const nextStatus = pair.find((s) => s.id === dto.status_id);
      if (
        currentStatus?.allowed_next_status_ids &&
        currentStatus.allowed_next_status_ids.length > 0 &&
        !currentStatus.allowed_next_status_ids.includes(dto.status_id)
      ) {
        throw new BadRequestException(
          `Transition from "${currentStatus.name}" to "${nextStatus?.name ?? 'target'}" is not allowed by workflow rules.`,
        );
      }
      const nextResolution =
        dto.resolution !== undefined ? dto.resolution : task.resolution;
      if (nextStatus?.require_resolution && !nextResolution) {
        throw new BadRequestException(
          `Resolution is required before moving to "${nextStatus.name}".`,
        );
      }

      await this.logActivity(
        user,
        task.id,
        'STATUS_CHANGED',
        'status_id',
        task.status_id,
        dto.status_id,
      );
      task.status_id = dto.status_id;
    }

    if (dto.assignee_id !== undefined && dto.assignee_id !== task.assignee_id) {
      await this.logActivity(
        user,
        task.id,
        'ASSIGNEE_CHANGED',
        'assignee_id',
        task.assignee_id,
        dto.assignee_id,
      );
      task.assignee_id = dto.assignee_id;
    }

    if (dto.title !== undefined) task.title = dto.title.trim();
    if (dto.description !== undefined) task.description = dto.description;
    if (dto.task_type !== undefined) task.task_type = dto.task_type;
    if (dto.priority !== undefined) task.priority = dto.priority;
    if (dto.due_date !== undefined) task.due_date = dto.due_date;
    if (dto.start_date !== undefined) task.start_date = dto.start_date;
    if (dto.sprint_id !== undefined) task.sprint_id = dto.sprint_id;
    if (dto.epic_id !== undefined) task.epic_id = dto.epic_id;
    if (dto.story_points !== undefined) task.story_points = dto.story_points;
    if (dto.resolution !== undefined) task.resolution = dto.resolution;
    if (dto.is_triage !== undefined) task.is_triage = dto.is_triage;
    if (dto.position !== undefined) task.position = dto.position;
    if (dto.is_flagged !== undefined) task.is_flagged = dto.is_flagged;
    if (dto.labels !== undefined) task.labels = dto.labels;
    if (dto.recurrence !== undefined)
      this.applyRecurrence(task, dto.recurrence);

    const saved = await this.taskRepo.save(task);
    if (saved.assignee_id !== previousAssigneeId) {
      void this.notifier?.taskAssigned(
        this.notifyActor(user),
        saved,
        previousAssigneeId,
      );
    }
    const changes = changedFields(previous, saved);
    if (changes) {
      void this.notifier?.taskUpdated(this.notifyActor(user), saved, changes);
    }
    // Only a real change fires rules; re-sending the same status does not.
    if (saved.status_id !== previousStatusId) {
      void this.notifier?.statusChanged(
        this.notifyActor(user),
        saved,
        previousStatusId,
      );
      await this.extrasService?.runStatusChangedAutomations(
        automationContextFor(user),
        saved,
        previousStatusId,
      );
    }
    return saved;
  }

  /**
   * Applies one change to many tasks in a single request. Each task goes
   * through updateTask, so workflow rules, history, automations and
   * notifications behave exactly as for a single edit. A task that fails
   * (e.g. a blocked transition) is reported and the rest still apply.
   */
  async bulkUpdateTasks(
    user: LoggedInUser,
    projectId: string,
    dto: BulkUpdateWorkTasksDto,
  ) {
    await this.assertProject(user, projectId);
    const inProject = await this.taskRepo.find({
      where: {
        id: In(dto.task_ids),
        project_id: projectId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
      select: ['id'],
    });
    const valid = new Set(inProject.map((t) => t.id));

    const updated: WorkTask[] = [];
    const failed: Array<{ id: string; message: string }> = [];
    for (const id of dto.task_ids) {
      if (!valid.has(id)) {
        failed.push({ id, message: 'Task not found in this project.' });
        continue;
      }
      try {
        updated.push(await this.updateTask(user, id, dto.patch));
      } catch (err) {
        failed.push({ id, message: (err as Error).message });
      }
    }
    return { updated, failed };
  }

  /** Soft-deletes many tasks of one project with a single statement */
  async bulkDeleteTasks(
    user: LoggedInUser,
    projectId: string,
    dto: BulkDeleteWorkTasksDto,
  ) {
    await this.assertProject(user, projectId);
    const where = {
      id: In(dto.task_ids),
      project_id: projectId,
      organization_id: user.organizationId,
      status: Status.ACTIVE,
    };
    // Who to tell is read before the delete; the update itself stays one statement
    const doomed = this.notifier
      ? await this.taskRepo.find({
          where,
          select: [
            'id',
            'project_id',
            'task_key',
            'title',
            'assignee_id',
            'reporter_id',
            'organization_id',
          ],
        })
      : [];
    // One timestamp for the whole batch, so a restore can tell which
    // sub-items went with their parent
    const now = new Date();
    const result = await this.taskRepo.update(where, {
      status: Status.DELETED,
      modified_by: user.userId,
      deleted_by: user.userId,
      deleted_at: now,
    });
    void this.notifier?.tasksDeleted(this.notifyActor(user), doomed);
    return { deleted: result.affected ?? 0 };
  }

  /**
   * Sets or clears a task's repeat rule. The task's own due date (or start
   * date, or today) is the first occurrence; the nightly job creates copies
   * from the next occurrence on, never for days already past.
   */
  private applyRecurrence(task: WorkTask, input: WorkRecurrenceDto | null) {
    if (input === null) {
      task.recurrence = null;
      task.recurrence_next_date = null;
      return;
    }
    if (task.parent_task_id) {
      throw new BadRequestException('Sub-items cannot repeat.');
    }
    const today = utcToday();
    const anchor = task.due_date ?? task.start_date ?? today;
    let rule: WorkRecurrence;
    try {
      rule = normaliseRecurrence(
        {
          frequency: input.frequency,
          interval: input.interval ?? 1,
          weekdays: input.weekdays,
          end_date: input.end_date ? input.end_date.slice(0, 10) : null,
        },
        anchor.slice(0, 10),
      );
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
    const yesterday = addDaysIso(today, -1);
    task.recurrence = rule;
    task.recurrence_next_date = nextOccurrence(
      rule,
      rule.anchor_date > yesterday ? rule.anchor_date : yesterday,
    );
  }

  async cloneTask(user: LoggedInUser, taskId: string) {
    const original = await this.taskRepo.findOne({
      where: {
        id: taskId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!original) throw new NotFoundException('Task not found.');
    return this.createTask(user, original.project_id, {
      title: `${original.title} (Copy)`,
      description: original.description,
      status_id: original.status_id,
      task_type: original.task_type,
      priority: original.priority,
      assignee_id: original.assignee_id,
      sprint_id: original.sprint_id,
      epic_id: original.epic_id,
      story_points: original.story_points,
      labels: original.labels,
      custom_values: original.custom_values,
    });
  }

  async deleteTask(user: LoggedInUser, taskId: string) {
    const task = await this.taskRepo.findOne({
      where: {
        id: taskId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!task) throw new NotFoundException('Task not found.');
    task.status = Status.DELETED;
    task.modified_by = user.userId;
    task.deleted_by = user.userId;
    task.deleted_at = new Date();
    await this.taskRepo.save(task);
    await this.logActivity(user, task.id, 'DELETED');
    void this.notifier?.tasksDeleted(this.notifyActor(user), [task]);
    return { deleted: true };
  }

  /**
   * Undoes a delete. The task must belong to the given (active) project.
   * Sub-items deleted in the same operation (same deleted_at, e.g. a bulk
   * delete that included them) come back with it; sub-items deleted on their
   * own stay deleted. A restored sub-item whose parent is still deleted is
   * restored too, but stays hidden until its parent is.
   */
  async restoreTask(user: LoggedInUser, projectId: string, taskId: string) {
    await this.assertProject(user, projectId);
    const task = await this.taskRepo.findOne({
      where: {
        id: taskId,
        project_id: projectId,
        organization_id: user.organizationId,
      },
    });
    if (!task) throw new NotFoundException('Task not found.');
    if (task.status === Status.ACTIVE) {
      return { restored: true, task, sub_items: [] as WorkTask[] };
    }
    if (task.status !== Status.DELETED) {
      throw new BadRequestException('This task cannot be restored.');
    }

    const deletedAt = task.deleted_at;
    const subItems = deletedAt
      ? (
          await this.taskRepo.find({
            where: {
              parent_task_id: task.id,
              project_id: projectId,
              organization_id: user.organizationId,
              status: Status.DELETED,
            },
          })
        ).filter(
          (s) =>
            s.deleted_at &&
            new Date(s.deleted_at).getTime() === new Date(deletedAt).getTime(),
        )
      : [];

    const restore = (t: WorkTask) => {
      t.status = Status.ACTIVE;
      t.modified_by = user.userId;
      t.deleted_at = null as unknown as Date;
      t.deleted_by = null as unknown as string;
    };
    restore(task);
    subItems.forEach(restore);
    await this.taskRepo.save([task, ...subItems]);
    for (const t of [task, ...subItems]) {
      await this.logActivity(user, t.id, 'RESTORED');
    }
    return { restored: true, task, sub_items: subItems };
  }

  async addComment(user: LoggedInUser, taskId: string, dto: AddWorkCommentDto) {
    const task = await this.taskRepo.findOne({
      where: {
        id: taskId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!task) throw new NotFoundException('Task not found.');

    const comment = await this.commentRepo.save(
      this.commentRepo.create({
        task_id: taskId,
        author_id: user.userId,
        body: dto.body.trim(),
        is_internal: dto.is_internal ?? false,
        organization_id: user.organizationId,
        enterprise_id: user.enterpriseId,
        status: Status.ACTIVE,
      }),
    );
    // Commenting on a task means you care about it: keep the author posted.
    const watchers = task.watcher_ids ?? [];
    const follow = !watchers.includes(user.userId);
    if (follow) task.watcher_ids = [...watchers, user.userId];
    await Promise.all([
      this.logActivity(user, taskId, 'COMMENTED'),
      follow
        ? this.taskRepo.update(task.id, { watcher_ids: task.watcher_ids })
        : undefined,
    ]);
    const mentionedIds = extractMentionedUserIds(comment.body);
    void this.notifier?.mentioned(
      this.notifyActor(user),
      task,
      comment.body,
      mentionedIds,
    );
    void this.notifier?.commentAdded(
      this.notifyActor(user),
      task,
      comment.body,
      mentionedIds,
    );
    return comment;
  }

  private async findOwnComment(user: LoggedInUser, commentId: string) {
    const comment = await this.commentRepo.findOne({
      where: {
        id: commentId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!comment) throw new NotFoundException('Comment not found.');
    if (comment.author_id !== user.userId && !user.isPlatformAdmin) {
      throw new ForbiddenException('You can only change your own comments.');
    }
    return comment;
  }

  async updateComment(
    user: LoggedInUser,
    commentId: string,
    dto: UpdateWorkCommentDto,
  ) {
    const comment = await this.findOwnComment(user, commentId);
    const mentionedBefore = new Set(extractMentionedUserIds(comment.body));
    comment.body = dto.body.trim();
    if (dto.is_internal !== undefined) comment.is_internal = dto.is_internal;
    comment.modified_by = user.userId;
    const saved = await this.commentRepo.save(comment);
    await this.logActivity(user, comment.task_id, 'COMMENT_EDITED');
    // Notify only people newly mentioned by this edit
    const newlyMentioned = extractMentionedUserIds(saved.body).filter(
      (id) => !mentionedBefore.has(id),
    );
    if (newlyMentioned.length > 0) {
      const task = await this.taskRepo.findOne({
        where: { id: saved.task_id, organization_id: user.organizationId },
      });
      if (task) {
        void this.notifier?.mentioned(
          this.notifyActor(user),
          task,
          saved.body,
          newlyMentioned,
        );
      }
    }
    return saved;
  }

  async deleteComment(user: LoggedInUser, commentId: string) {
    const comment = await this.findOwnComment(user, commentId);
    comment.status = Status.DELETED;
    comment.modified_by = user.userId;
    await this.commentRepo.save(comment);
    await this.logActivity(user, comment.task_id, 'COMMENT_DELETED');
    return { deleted: true };
  }
}
