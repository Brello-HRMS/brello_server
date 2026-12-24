import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { Status } from '../../../common/enums';
import { WorkSprint } from '../entities/work-sprint.entity';
import { WorkTaskLink } from '../entities/work-task-link.entity';
import {
  WorkAutomationRule,
  WorkAutomationTrigger,
} from '../entities/work-automation-rule.entity';
import { WorkTaskActivity } from '../entities/work-task-activity.entity';
import { WorkSpacePage } from '../entities/work-space-page.entity';
import { WorkTimeLog } from '../entities/work-time-log.entity';
import { WorkTask } from '../entities/work-task.entity';
import { WorkWorkflowStatus } from '../entities/work-workflow-status.entity';
import { WorkProject } from '../entities/work-project.entity';
import { WorkSavedFilter } from '../entities/work-saved-filter.entity';
import { WorkTaskAttachment } from '../entities/work-task-attachment.entity';
import { WorkNotificationService } from './work-notification.service';
import { WorkBurndownService } from './work-burndown.service';
import { TimesheetService } from '../../timesheet/services/timesheet.service';
import {
  CreateAutomationRuleDto,
  CreateSavedFilterDto,
  CreateSpacePageDto,
  CreateSprintDto,
  CreateTaskAttachmentDto,
  CreateTaskLinkDto,
  InboundEmailTicketDto,
  LogWorkTimeDto,
  UpdateAutomationRuleDto,
  UpdateSpacePageDto,
  UpdateSavedFilterDto,
  UpdateSprintDto,
} from '../dto/work.dto';
import { defaultPriorityKey, defaultTypeKey } from '../utils/work-schema';
import { allocateTaskKey } from '../utils/work-key';

/** Who an automation run acts for: the user who caused it, or the project owner for email intake. */
export interface AutomationContext {
  organizationId: string;
  enterpriseId: string;
  actorId: string;
}

export const automationContextFor = (
  user: LoggedInUser,
): AutomationContext => ({
  organizationId: user.organizationId,
  enterpriseId: user.enterpriseId,
  actorId: user.userId,
});

@Injectable()
export class WorkExtrasService {
  private readonly logger = new Logger(WorkExtrasService.name);

  constructor(
    @InjectRepository(WorkSprint)
    private readonly sprintRepo: Repository<WorkSprint>,
    @InjectRepository(WorkTaskLink)
    private readonly linkRepo: Repository<WorkTaskLink>,
    @InjectRepository(WorkAutomationRule)
    private readonly ruleRepo: Repository<WorkAutomationRule>,
    @InjectRepository(WorkSpacePage)
    private readonly pageRepo: Repository<WorkSpacePage>,
    @InjectRepository(WorkTimeLog)
    private readonly timeRepo: Repository<WorkTimeLog>,
    @InjectRepository(WorkTask)
    private readonly taskRepo: Repository<WorkTask>,
    @InjectRepository(WorkWorkflowStatus)
    private readonly statusRepo: Repository<WorkWorkflowStatus>,
    @InjectRepository(WorkProject)
    private readonly projectRepo: Repository<WorkProject>,
    @InjectRepository(WorkSavedFilter)
    private readonly filterRepo: Repository<WorkSavedFilter>,
    @InjectRepository(WorkTaskAttachment)
    private readonly attachmentRepo: Repository<WorkTaskAttachment>,
    @InjectRepository(WorkTaskActivity)
    private readonly activityRepo: Repository<WorkTaskActivity>,
    @Optional() private readonly notifier?: WorkNotificationService,
    @Optional() private readonly burndown?: WorkBurndownService,
    @Optional() private readonly timesheets?: TimesheetService,
  ) {}

  /** Throws unless the project exists, is active and belongs to the caller's organisation. */
  private notifyActor(user: LoggedInUser) {
    return { organizationId: user.organizationId, actorId: user.userId };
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

  private async findSprint(user: LoggedInUser, sprintId: string) {
    const sprint = await this.sprintRepo.findOne({
      where: {
        id: sprintId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!sprint) throw new NotFoundException('Sprint not found.');
    return sprint;
  }

  // ─── Sprints / Cycles ──────────────────────────────────────────────────────

  listSprints(user: LoggedInUser, projectId: string) {
    return this.sprintRepo.find({
      where: {
        project_id: projectId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
      order: { created_at: 'DESC' },
    });
  }

  async createSprint(
    user: LoggedInUser,
    projectId: string,
    dto: CreateSprintDto,
  ) {
    await this.assertProject(user, projectId);
    this.assertDateRange(dto.start_date, dto.end_date);
    return this.sprintRepo.save(
      this.sprintRepo.create({
        project_id: projectId,
        name: dto.name.trim(),
        goal: dto.goal ?? null,
        start_date: dto.start_date ?? null,
        end_date: dto.end_date ?? null,
        sprint_status: 'PLANNED',
        organization_id: user.organizationId,
        enterprise_id: user.enterpriseId,
        status: Status.ACTIVE,
      }),
    );
  }

  private assertDateRange(start?: string | null, end?: string | null) {
    if (start && end && end < start) {
      throw new BadRequestException('End date cannot be before start date.');
    }
  }

  async updateSprint(
    user: LoggedInUser,
    sprintId: string,
    dto: UpdateSprintDto,
  ) {
    const sprint = await this.findSprint(user, sprintId);
    const start =
      dto.start_date !== undefined ? dto.start_date : sprint.start_date;
    const end = dto.end_date !== undefined ? dto.end_date : sprint.end_date;
    this.assertDateRange(start, end);
    if (dto.name !== undefined) sprint.name = dto.name.trim();
    if (dto.goal !== undefined) sprint.goal = dto.goal;
    sprint.start_date = start ?? null;
    sprint.end_date = end ?? null;
    sprint.modified_by = user.userId;
    return this.sprintRepo.save(sprint);
  }

  /** Soft-deletes the sprint and moves its tasks back to the backlog. */
  async deleteSprint(user: LoggedInUser, sprintId: string) {
    const sprint = await this.findSprint(user, sprintId);
    const moved = await this.taskRepo.update(
      {
        sprint_id: sprint.id,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
      { sprint_id: null },
    );
    sprint.status = Status.DELETED;
    sprint.modified_by = user.userId;
    await this.sprintRepo.save(sprint);
    return { deleted: true, movedToBacklogCount: moved.affected ?? 0 };
  }

  async startSprint(user: LoggedInUser, sprintId: string) {
    const sprint = await this.sprintRepo.findOne({
      where: {
        id: sprintId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!sprint) throw new NotFoundException('Sprint not found.');
    sprint.sprint_status = 'ACTIVE';
    if (!sprint.start_date) {
      sprint.start_date = new Date().toISOString().split('T')[0];
    }
    const saved = await this.sprintRepo.save(sprint);
    // Day-one baseline for the burndown
    await this.burndown?.safeRecordSnapshot(saved);
    if (this.notifier) {
      const tasks = await this.taskRepo.find({
        where: {
          sprint_id: saved.id,
          organization_id: user.organizationId,
          status: Status.ACTIVE,
        },
      });
      void this.notifier.sprintStarted(this.notifyActor(user), saved, tasks);
    }
    return saved;
  }

  async completeSprint(user: LoggedInUser, sprintId: string) {
    const sprint = await this.sprintRepo.findOne({
      where: {
        id: sprintId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!sprint) throw new NotFoundException('Sprint not found.');

    const statuses = await this.statusRepo.find({
      where: {
        project_id: sprint.project_id,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    const doneIds = new Set(
      statuses.filter((s) => s.category === 'DONE').map((s) => s.id),
    );

    const tasks = await this.taskRepo.find({
      where: {
        sprint_id: sprint.id,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });

    let completedPoints = 0;
    const rollover: WorkTask[] = [];
    for (const t of tasks) {
      if (doneIds.has(t.status_id)) {
        completedPoints += t.story_points ?? 1;
      } else {
        t.sprint_id = null; // Roll back to backlog
        rollover.push(t);
      }
    }
    // Final burndown point, taken while unfinished work is still in the sprint
    await this.burndown?.safeRecordSnapshot(sprint);
    if (rollover.length > 0) {
      await this.taskRepo.save(rollover);
    }

    sprint.sprint_status = 'COMPLETED';
    sprint.completed_points = completedPoints;
    await this.sprintRepo.save(sprint);
    void this.notifier?.sprintCompleted(
      this.notifyActor(user),
      sprint,
      tasks,
      new Set(rollover.map((t) => t.id)),
    );
    return { sprint, rolledOverCount: rollover.length, completedPoints };
  }

  // ─── Task Links / Dependencies ─────────────────────────────────────────────

  async addTaskLink(
    user: LoggedInUser,
    sourceTaskId: string,
    dto: CreateTaskLinkDto,
  ) {
    if (sourceTaskId === dto.target_task_id) {
      throw new BadRequestException('Cannot link a task to itself.');
    }
    const source = await this.taskRepo.findOne({
      where: {
        id: sourceTaskId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    const target = await this.taskRepo.findOne({
      where: {
        id: dto.target_task_id,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!source || !target) throw new NotFoundException('Task not found.');

    return this.linkRepo.save(
      this.linkRepo.create({
        project_id: source.project_id,
        source_task_id: source.id,
        target_task_id: target.id,
        link_type: dto.link_type,
        organization_id: user.organizationId,
        enterprise_id: user.enterpriseId,
        status: Status.ACTIVE,
      }),
    );
  }

  listProjectLinks(user: LoggedInUser, projectId: string) {
    return this.linkRepo.find({
      where: {
        project_id: projectId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
  }

  async deleteTaskLink(user: LoggedInUser, linkId: string) {
    const link = await this.linkRepo.findOne({
      where: {
        id: linkId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!link) throw new NotFoundException('Link not found.');
    link.status = Status.DELETED;
    await this.linkRepo.save(link);
    return { deleted: true };
  }

  // ─── Automation Rules ──────────────────────────────────────────────────────

  listAutomations(user: LoggedInUser, projectId: string) {
    return this.ruleRepo.find({
      where: {
        project_id: projectId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
      order: { created_at: 'DESC' },
    });
  }

  async createAutomation(
    user: LoggedInUser,
    projectId: string,
    dto: CreateAutomationRuleDto,
  ) {
    await this.assertProject(user, projectId);
    return this.ruleRepo.save(
      this.ruleRepo.create({
        project_id: projectId,
        name: dto.name.trim(),
        trigger_type: dto.trigger_type,
        conditions: dto.conditions ?? {},
        actions: dto.actions ?? {},
        is_enabled: true,
        organization_id: user.organizationId,
        enterprise_id: user.enterpriseId,
        status: Status.ACTIVE,
      }),
    );
  }

  async updateAutomation(
    user: LoggedInUser,
    ruleId: string,
    dto: UpdateAutomationRuleDto,
  ) {
    const rule = await this.ruleRepo.findOne({
      where: {
        id: ruleId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!rule) throw new NotFoundException('Rule not found.');
    if (dto.name !== undefined) rule.name = dto.name.trim();
    if (dto.is_enabled !== undefined) rule.is_enabled = dto.is_enabled;
    if (dto.conditions !== undefined) rule.conditions = dto.conditions;
    if (dto.actions !== undefined) rule.actions = dto.actions;
    rule.modified_by = user.userId;
    return this.ruleRepo.save(rule);
  }

  async deleteAutomation(user: LoggedInUser, ruleId: string) {
    const rule = await this.ruleRepo.findOne({
      where: {
        id: ruleId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!rule) throw new NotFoundException('Rule not found.');
    rule.status = Status.DELETED;
    await this.ruleRepo.save(rule);
    return { deleted: true };
  }

  // ─── Automation engine ─────────────────────────────────────────────────────
  //
  // Entry points:
  //   runTaskCreatedAutomations   — after a task is created (UI, clone, email)
  //   runStatusChangedAutomations — after a person changes a task's status
  //
  // A status that a rule sets does NOT fire ON_STATUS_CHANGE again, so rules
  // can't loop. It does count towards ON_ALL_SUBITEMS_DONE on the parent: when
  // a sub-item reaches a DONE-category status and every other active sub-item
  // of its parent is DONE too, the parent's ON_ALL_SUBITEMS_DONE rules run once.
  // Rule errors are logged and swallowed: the change that triggered them is
  // already saved, and a broken rule must not turn it into a failed request.

  async runTaskCreatedAutomations(ctx: AutomationContext, task: WorkTask) {
    await this.safely('ON_TASK_CREATED', task.id, async () => {
      const statuses = await this.loadStatusMap(ctx, task.project_id);
      const before = task.status_id;
      await this.applyRules(ctx, 'ON_TASK_CREATED', task, statuses);
      // A sub-item created straight into Done (or moved there by a rule) can
      // finish its parent's checklist.
      if (task.status_id !== before || this.isDone(statuses, task.status_id)) {
        await this.checkParentSubItemsDone(ctx, task, statuses);
      }
    });
  }

  async runStatusChangedAutomations(
    ctx: AutomationContext,
    task: WorkTask,
    previousStatusId: string,
  ) {
    await this.safely('ON_STATUS_CHANGE', task.id, async () => {
      const statuses = await this.loadStatusMap(ctx, task.project_id);
      await this.applyRules(ctx, 'ON_STATUS_CHANGE', task, statuses);
      if (
        !this.isDone(statuses, previousStatusId) &&
        this.isDone(statuses, task.status_id)
      ) {
        await this.checkParentSubItemsDone(ctx, task, statuses);
      }
    });
  }

  private async safely(
    trigger: string,
    taskId: string,
    run: () => Promise<void>,
  ) {
    try {
      await run();
    } catch (err) {
      this.logger.error(
        `Automation run ${trigger} failed for task ${taskId}: ${(err as Error)?.message ?? err}`,
      );
    }
  }

  private async loadStatusMap(ctx: AutomationContext, projectId: string) {
    const statuses = await this.statusRepo.find({
      where: {
        project_id: projectId,
        organization_id: ctx.organizationId,
        status: Status.ACTIVE,
      },
    });
    return new Map(statuses.map((st) => [st.id, st]));
  }

  private isDone(
    statuses: Map<string, WorkWorkflowStatus>,
    statusId: string | null,
  ) {
    return !!statusId && statuses.get(statusId)?.category === 'DONE';
  }

  private async checkParentSubItemsDone(
    ctx: AutomationContext,
    subItem: WorkTask,
    statuses: Map<string, WorkWorkflowStatus>,
  ) {
    if (!subItem.parent_task_id) return;
    const [parent, siblings] = await Promise.all([
      this.taskRepo.findOne({
        where: {
          id: subItem.parent_task_id,
          organization_id: ctx.organizationId,
          status: Status.ACTIVE,
        },
      }),
      this.taskRepo.find({
        where: {
          parent_task_id: subItem.parent_task_id,
          organization_id: ctx.organizationId,
          status: Status.ACTIVE,
        },
      }),
    ]);
    if (!parent || siblings.length === 0) return;
    // `siblings` was read from the DB, so use the in-memory status for this sub-item
    const allDone = siblings.every((t) =>
      this.isDone(
        statuses,
        t.id === subItem.id ? subItem.status_id : t.status_id,
      ),
    );
    if (allDone) {
      await this.applyRules(ctx, 'ON_ALL_SUBITEMS_DONE', parent, statuses);
    }
  }

  /**
   * Applies every enabled rule for the trigger to the task, oldest rule first,
   * and saves once. Each change is written to the task's history with the
   * rule's name. A rule whose target status no longer exists in the project is
   * skipped. Returns true when the task changed.
   */
  private async applyRules(
    ctx: AutomationContext,
    trigger: WorkAutomationTrigger,
    task: WorkTask,
    statuses: Map<string, WorkWorkflowStatus>,
  ): Promise<boolean> {
    const rules = await this.ruleRepo.find({
      where: {
        project_id: task.project_id,
        organization_id: ctx.organizationId,
        trigger_type: trigger,
        is_enabled: true,
        status: Status.ACTIVE,
      },
      order: { created_at: 'ASC' },
    });
    if (rules.length === 0) return false;

    const statusBefore = task.status_id;
    let statusRule: WorkAutomationRule | null = null;
    const history: WorkTaskActivity[] = [];
    const record = (
      rule: WorkAutomationRule,
      action: string,
      oldV: string | null,
      newV: string | null,
    ) =>
      history.push(
        this.activityRepo.create({
          task_id: task.id,
          actor_id: ctx.actorId,
          action,
          field_name:
            action === 'AUTOMATION_STATUS_CHANGED' ? 'status_id' : 'is_flagged',
          old_value: oldV,
          new_value: newV,
          description: rule.name,
          organization_id: ctx.organizationId,
          enterprise_id: ctx.enterpriseId,
          status: Status.ACTIVE,
        }),
      );

    for (const rule of rules) {
      const target = rule.actions?.set_status_id;
      if (typeof target === 'string' && target !== task.status_id) {
        if (statuses.has(target)) {
          record(rule, 'AUTOMATION_STATUS_CHANGED', task.status_id, target);
          task.status_id = target;
          statusRule = rule;
        } else {
          this.logger.warn(
            `Automation "${rule.name}" (${rule.id}) skipped: status ${target} is not active in project ${task.project_id}`,
          );
        }
      }
      if (rule.actions?.flag_task === true && !task.is_flagged) {
        record(rule, 'AUTOMATION_FLAGGED', 'false', 'true');
        task.is_flagged = true;
      }
    }

    if (history.length === 0) return false;
    await this.taskRepo.save(task);
    await this.activityRepo.save(history);
    if (statusRule && task.status_id !== statusBefore) {
      void this.notifier?.statusChanged(
        {
          organizationId: ctx.organizationId,
          actorId: ctx.actorId,
          ruleName: statusRule.name,
        },
        task,
        statusBefore,
      );
    }
    return true;
  }

  // ─── Knowledge Spaces (Confluence-style Pages) ─────────────────────────────

  listSpacePages(user: LoggedInUser, projectId: string) {
    return this.pageRepo.find({
      where: {
        project_id: projectId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
      order: { position: 'ASC', created_at: 'ASC' },
    });
  }

  async createSpacePage(
    user: LoggedInUser,
    projectId: string,
    dto: CreateSpacePageDto,
  ) {
    await this.assertProject(user, projectId);
    if (dto.parent_page_id) {
      const parent = await this.pageRepo.findOne({
        where: {
          id: dto.parent_page_id,
          project_id: projectId,
          organization_id: user.organizationId,
          status: Status.ACTIVE,
        },
      });
      if (!parent)
        throw new BadRequestException('Parent page not found in this project.');
    }
    // New pages go to the end of their parent's list
    const last = await this.pageRepo.maximum('position', {
      project_id: projectId,
      organization_id: user.organizationId,
      status: Status.ACTIVE,
      parent_page_id: dto.parent_page_id ? dto.parent_page_id : IsNull(),
    });
    return this.pageRepo.save(
      this.pageRepo.create({
        project_id: projectId,
        parent_page_id: dto.parent_page_id ?? null,
        position: (last ?? 0) + 1,
        title: dto.title.trim(),
        content: dto.content ?? '',
        author_id: user.userId,
        is_verified: false,
        organization_id: user.organizationId,
        enterprise_id: user.enterpriseId,
        status: Status.ACTIVE,
      }),
    );
  }

  async updateSpacePage(
    user: LoggedInUser,
    pageId: string,
    dto: UpdateSpacePageDto,
  ) {
    const page = await this.pageRepo.findOne({
      where: {
        id: pageId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!page) throw new NotFoundException('Page not found.');
    if (dto.title !== undefined) page.title = dto.title.trim();
    if (dto.content !== undefined) page.content = dto.content;
    if (dto.is_verified !== undefined) page.is_verified = dto.is_verified;
    if (dto.parent_page_id !== undefined) {
      await this.assertValidPageParent(user, page, dto.parent_page_id);
      page.parent_page_id = dto.parent_page_id;
    }
    if (dto.position !== undefined) page.position = dto.position;
    return this.pageRepo.save(page);
  }

  /** A page can move under any page of its project except itself or its own sub-pages */
  private async assertValidPageParent(
    user: LoggedInUser,
    page: WorkSpacePage,
    parentId: string | null,
  ) {
    if (!parentId) return;
    if (parentId === page.id)
      throw new BadRequestException('A page cannot be placed inside itself.');
    const pages = await this.pageRepo.find({
      select: { id: true, parent_page_id: true },
      where: {
        project_id: page.project_id,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    const parentOf = new Map(pages.map((p) => [p.id, p.parent_page_id]));
    if (!parentOf.has(parentId))
      throw new BadRequestException('Parent page not found in this project.');
    const seen = new Set<string>();
    let current: string | null | undefined = parentId;
    while (current && !seen.has(current)) {
      if (current === page.id)
        throw new BadRequestException(
          'A page cannot be placed inside one of its own sub-pages.',
        );
      seen.add(current);
      current = parentOf.get(current);
    }
  }

  /** Soft-deletes the page; its child pages move up to the deleted page's parent. */
  async deleteSpacePage(user: LoggedInUser, pageId: string) {
    const page = await this.pageRepo.findOne({
      where: {
        id: pageId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!page) throw new NotFoundException('Page not found.');
    await this.pageRepo.update(
      {
        parent_page_id: page.id,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
      { parent_page_id: page.parent_page_id },
    );
    page.status = Status.DELETED;
    page.modified_by = user.userId;
    await this.pageRepo.save(page);
    return { deleted: true };
  }

  // ─── Time Logs & Insights ──────────────────────────────────────────────────

  async listTimeLogs(user: LoggedInUser, taskId: string) {
    const task = await this.taskRepo.findOne({
      where: {
        id: taskId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!task) throw new NotFoundException('Task not found.');
    return this.timeRepo.find({
      where: {
        task_id: task.id,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
      order: { logged_date: 'DESC', created_at: 'DESC' },
    });
  }

  /** Only the person who logged the time can remove it; the task total is reduced to match. */
  async deleteTimeLog(user: LoggedInUser, logId: string) {
    const entry = await this.timeRepo.findOne({
      where: {
        id: logId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!entry) throw new NotFoundException('Time entry not found.');
    if (entry.user_id !== user.userId && !user.isPlatformAdmin) {
      throw new ForbiddenException(
        'You can only remove time you logged yourself.',
      );
    }
    entry.status = Status.DELETED;
    entry.modified_by = user.userId;
    await this.timeRepo.save(entry);
    const timesheetEntryRemoved = await this.removeTimesheetDraft(user, entry);

    const task = await this.taskRepo.findOne({
      where: { id: entry.task_id, organization_id: user.organizationId },
    });
    if (task) {
      task.logged_minutes = Math.max(
        0,
        (task.logged_minutes ?? 0) - entry.minutes,
      );
      await this.taskRepo.save(task);
    }
    return {
      deleted: true,
      total_logged_minutes: task?.logged_minutes ?? 0,
      timesheet_entry_removed: timesheetEntryRemoved,
    };
  }

  async logTime(user: LoggedInUser, taskId: string, dto: LogWorkTimeDto) {
    const task = await this.taskRepo.findOne({
      where: {
        id: taskId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!task) throw new NotFoundException('Task not found.');

    const entry = await this.timeRepo.save(
      this.timeRepo.create({
        project_id: task.project_id,
        task_id: task.id,
        user_id: user.userId,
        minutes: dto.minutes,
        is_billable: dto.is_billable ?? true,
        note: dto.note ?? null,
        logged_date: new Date().toISOString().split('T')[0],
        organization_id: user.organizationId,
        enterprise_id: user.enterpriseId,
        status: Status.ACTIVE,
      }),
    );
    task.logged_minutes = (task.logged_minutes ?? 0) + dto.minutes;
    await this.taskRepo.save(task);
    const timesheetEntryId = await this.syncToTimesheet(user, task, entry);
    return {
      entry,
      total_logged_minutes: task.logged_minutes,
      timesheet_entry_id: timesheetEntryId,
    };
  }

  /**
   * When the task's project is linked to a client project, the logged time
   * becomes a draft, hours-only timesheet entry ("KEY-12 Title"). The link is
   * stored on the time log, so a log never creates a second entry. Failures
   * are logged and never undo the time log itself.
   */
  private async syncToTimesheet(
    user: LoggedInUser,
    task: WorkTask,
    log: WorkTimeLog,
  ): Promise<string | null> {
    if (!this.timesheets || log.timesheet_entry_id) {
      return log.timesheet_entry_id ?? null;
    }
    try {
      const project = await this.projectRepo.findOne({
        where: { id: task.project_id, organization_id: user.organizationId },
        select: ['id', 'client_project_id'],
      });
      if (!project?.client_project_id) return null;
      const entryId = await this.timesheets.createFromWorkTimeLog({
        organizationId: user.organizationId,
        enterpriseId: user.enterpriseId,
        userId: log.user_id,
        projectId: project.client_project_id,
        entryDate: log.logged_date,
        minutes: log.minutes,
        description: `${task.task_key} ${task.title}`,
        note: log.note,
      });
      if (!entryId) return null;
      log.timesheet_entry_id = entryId;
      await this.timeRepo.update(log.id, { timesheet_entry_id: entryId });
      return entryId;
    } catch (err) {
      this.logger.warn(
        `Timesheet sync failed for time log ${log.id}: ${(err as Error).message}`,
      );
      return null;
    }
  }

  /** Removes the draft timesheet entry a time log created, if it is still a draft. */
  private async removeTimesheetDraft(
    user: LoggedInUser,
    log: WorkTimeLog,
  ): Promise<boolean> {
    if (!this.timesheets || !log.timesheet_entry_id) return false;
    try {
      return await this.timesheets.removeWorkTimeLogEntry(
        user.organizationId,
        log.timesheet_entry_id,
        user.userId,
      );
    } catch (err) {
      this.logger.warn(
        `Could not remove timesheet entry for time log ${log.id}: ${(err as Error).message}`,
      );
      return false;
    }
  }

  async getProjectInsights(user: LoggedInUser, projectId: string) {
    const org = user.organizationId;
    // Counts and sums run in the database: only aggregates come back, not rows
    const topLevel = () =>
      this.taskRepo
        .createQueryBuilder('t')
        .where('t.organization_id = :org', { org })
        .andWhere('t.project_id = :projectId', { projectId })
        .andWhere('t.status = :active', { active: Status.ACTIVE })
        .andWhere('t.parent_task_id IS NULL');

    const [statuses, statusRows, sprints, epics, epicRows, timeRow] =
      await Promise.all([
        this.statusRepo.find({
          where: {
            project_id: projectId,
            organization_id: org,
            status: Status.ACTIVE,
          },
          order: { position: 'ASC' },
        }),
        topLevel()
          .select('t.status_id', 'status_id')
          .addSelect('COUNT(*)', 'count')
          .addSelect('SUM(CASE WHEN t.is_flagged THEN 1 ELSE 0 END)', 'flagged')
          .addSelect('SUM(CASE WHEN t.is_triage THEN 1 ELSE 0 END)', 'triage')
          .groupBy('t.status_id')
          .getRawMany<{
            status_id: string;
            count: string;
            flagged: string;
            triage: string;
          }>(),
        this.sprintRepo.find({
          where: {
            project_id: projectId,
            organization_id: org,
            status: Status.ACTIVE,
          },
          order: { created_at: 'ASC' },
        }),
        topLevel()
          .andWhere('t.task_type = :epic', { epic: 'EPIC' })
          .select(['t.id', 't.task_key', 't.title'])
          .getMany(),
        topLevel()
          .andWhere('t.epic_id IS NOT NULL')
          .select('t.epic_id', 'epic_id')
          .addSelect('t.status_id', 'status_id')
          .addSelect('COUNT(*)', 'count')
          .groupBy('t.epic_id')
          .addGroupBy('t.status_id')
          .getRawMany<{ epic_id: string; status_id: string; count: string }>(),
        this.timeRepo
          .createQueryBuilder('l')
          .select('COALESCE(SUM(l.minutes), 0)', 'total')
          .addSelect(
            'COALESCE(SUM(CASE WHEN l.is_billable THEN l.minutes ELSE 0 END), 0)',
            'billable',
          )
          .where('l.organization_id = :org', { org })
          .andWhere('l.project_id = :projectId', { projectId })
          .andWhere('l.status = :active', { active: Status.ACTIVE })
          .getRawOne<{ total: string; billable: string }>(),
      ]);

    const doneIds = new Set(
      statuses.filter((s) => s.category === 'DONE').map((s) => s.id),
    );
    const countByStatus = new Map(
      statusRows.map((r) => [r.status_id, Number(r.count)]),
    );
    const sum = (pick: (r: (typeof statusRows)[number]) => string) =>
      statusRows.reduce((acc, r) => acc + Number(pick(r)), 0);

    const byStatus = statuses.map((s) => ({
      status_id: s.id,
      name: s.name,
      category: s.category,
      color: s.color,
      count: countByStatus.get(s.id) ?? 0,
    }));
    const totalTasks = sum((r) => r.count);
    const completedTasks = statusRows
      .filter((r) => doneIds.has(r.status_id))
      .reduce((acc, r) => acc + Number(r.count), 0);

    // Burndown from daily snapshots (active sprint, else the last completed one)
    const sprintBurndown = this.burndown
      ? await this.burndown.getBurndown(org, sprints)
      : { sprint: null, tracked_since: null, points: [] };

    // Epic progress: top-level work items linked to each epic
    const epicTotals = new Map<string, { total: number; done: number }>();
    for (const row of epicRows) {
      const entry = epicTotals.get(row.epic_id) ?? { total: 0, done: 0 };
      entry.total += Number(row.count);
      if (doneIds.has(row.status_id)) entry.done += Number(row.count);
      epicTotals.set(row.epic_id, entry);
    }
    const epicRollups = epics.map((epic) => {
      const { total, done } = epicTotals.get(epic.id) ?? { total: 0, done: 0 };
      return {
        epic_id: epic.id,
        task_key: epic.task_key,
        title: epic.title,
        total,
        done,
        pct: total > 0 ? Math.round((done / total) * 100) : 0,
      };
    });

    return {
      totalTasks,
      completedTasks,
      completionPct:
        totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0,
      flaggedCount: sum((r) => r.flagged),
      triageCount: sum((r) => r.triage),
      byStatus,
      velocity: sprints
        .filter((s) => s.sprint_status === 'COMPLETED')
        .map((s) => ({ name: s.name, points: s.completed_points })),
      burndown: sprintBurndown.points,
      burndownSprint: sprintBurndown.sprint,
      burndownTrackedSince: sprintBurndown.tracked_since,
      epicRollups,
      totalLoggedMinutes: Number(timeRow?.total ?? 0),
      billableMinutes: Number(timeRow?.billable ?? 0),
    };
  }

  // ─── Saved Filters ─────────────────────────────────────────────────────────

  /** The caller's own filters plus filters shared with the project. */
  listFilters(user: LoggedInUser, projectId: string) {
    const base = {
      project_id: projectId,
      organization_id: user.organizationId,
      status: Status.ACTIVE,
    };
    return this.filterRepo.find({
      where: [
        { ...base, owner_id: user.userId },
        { ...base, is_shared: true },
      ],
      order: { created_at: 'ASC' },
    });
  }

  async createFilter(
    user: LoggedInUser,
    projectId: string,
    dto: CreateSavedFilterDto,
  ) {
    await this.assertProject(user, projectId);
    return this.filterRepo.save(
      this.filterRepo.create({
        project_id: projectId,
        owner_id: user.userId,
        name: dto.name.trim(),
        query: dto.query.trim(),
        is_shared: dto.is_shared ?? false,
        organization_id: user.organizationId,
        enterprise_id: user.enterpriseId,
        status: Status.ACTIVE,
      }),
    );
  }

  /** Rename a filter or change who sees it. Only its owner may do this. */
  async updateFilter(
    user: LoggedInUser,
    filterId: string,
    dto: UpdateSavedFilterDto,
  ) {
    const f = await this.filterRepo.findOne({
      where: {
        id: filterId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!f) throw new NotFoundException('Saved filter not found.');
    if (f.owner_id !== user.userId) {
      throw new ForbiddenException(
        'You can only change saved filters you created.',
      );
    }
    if (dto.name !== undefined) f.name = dto.name.trim();
    if (dto.is_shared !== undefined) f.is_shared = dto.is_shared;
    return this.filterRepo.save(f);
  }

  async deleteFilter(user: LoggedInUser, filterId: string) {
    const f = await this.filterRepo.findOne({
      where: {
        id: filterId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!f) throw new NotFoundException('Saved filter not found.');
    if (f.owner_id !== user.userId && !user.isPlatformAdmin) {
      throw new ForbiddenException(
        'You can only delete saved filters you created.',
      );
    }
    f.status = Status.DELETED;
    await this.filterRepo.save(f);
    return { deleted: true };
  }

  // ─── Task File Attachments ─────────────────────────────────────────────────

  listAttachments(user: LoggedInUser, taskId: string) {
    return this.attachmentRepo.find({
      where: {
        task_id: taskId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
      order: { created_at: 'DESC' },
    });
  }

  async addAttachment(
    user: LoggedInUser,
    taskId: string,
    dto: CreateTaskAttachmentDto,
  ) {
    const task = await this.taskRepo.findOne({
      where: {
        id: taskId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!task) throw new NotFoundException('Task not found.');
    return this.attachmentRepo.save(
      this.attachmentRepo.create({
        project_id: task.project_id,
        task_id: task.id,
        uploaded_by: user.userId,
        file_name: dto.file_name.trim(),
        file_url: dto.file_url,
        mime_type: dto.mime_type ?? null,
        file_size: dto.file_size ?? null,
        organization_id: user.organizationId,
        enterprise_id: user.enterpriseId,
        status: Status.ACTIVE,
      }),
    );
  }

  async deleteAttachment(user: LoggedInUser, attachmentId: string) {
    const att = await this.attachmentRepo.findOne({
      where: {
        id: attachmentId,
        organization_id: user.organizationId,
        status: Status.ACTIVE,
      },
    });
    if (!att) throw new NotFoundException('Attachment not found.');
    att.status = Status.DELETED;
    await this.attachmentRepo.save(att);
    return { deleted: true };
  }

  // ─── Email-to-Ticket Intake ────────────────────────────────────────────────

  async createTicketFromInboundEmail(
    projectToken: string,
    dto: InboundEmailTicketDto,
  ) {
    const project = await this.projectRepo.findOne({
      where: { inbound_email_token: projectToken, status: Status.ACTIVE },
    });
    if (!project) {
      throw new NotFoundException('Invalid inbound email project token.');
    }
    const statuses = await this.statusRepo.find({
      where: {
        project_id: project.id,
        organization_id: project.organization_id,
        status: Status.ACTIVE,
      },
      order: { position: 'ASC' },
    });
    const defaultStatus = statuses.find((s) => s.is_default) ?? statuses[0];
    if (!defaultStatus) {
      throw new BadRequestException('Project has no active workflow status.');
    }

    const taskKey = await allocateTaskKey(this.projectRepo, project);

    const task = await this.taskRepo.save(
      this.taskRepo.create({
        project_id: project.id,
        task_key: taskKey,
        status_id: defaultStatus.id,
        task_type: defaultTypeKey(project),
        title: dto.subject.trim(),
        description: [dto.from ? `From: ${dto.from}` : null, dto.body ?? '']
          .filter(Boolean)
          .join('\n\n'),
        priority: defaultPriorityKey(project),
        reporter_id: project.owner_id,
        is_triage: true,
        position: project.task_seq * 1000,
        labels: ['email-intake'],
        custom_values: {},
        organization_id: project.organization_id,
        enterprise_id: project.enterprise_id,
        status: Status.ACTIVE,
      }),
    );
    await this.runTaskCreatedAutomations(
      {
        organizationId: project.organization_id,
        enterpriseId: project.enterprise_id,
        actorId: project.owner_id,
      },
      task,
    );
    void this.notifier?.intakeReceived(project, task, dto.from);
    return task;
  }
}
