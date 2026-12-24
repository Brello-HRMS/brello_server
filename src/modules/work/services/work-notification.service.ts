import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Status } from '../../../common/enums';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';
import { NotificationService } from '../../notification/services/notification.service';
import { User } from '../../user/entities/user.entity';
import { WorkProject } from '../entities/work-project.entity';
import { WorkSprint } from '../entities/work-sprint.entity';
import { WorkTask } from '../entities/work-task.entity';
import { WorkWorkflowStatus } from '../entities/work-workflow-status.entity';
import { mentionsToPlainText } from '../utils/work-mentions';

/** Who caused the change. A rule's name is set when an automation did it. */
export interface WorkNotifyActor {
  organizationId: string;
  actorId: string;
  ruleName?: string;
}

/** Fields whose change is worth telling the assignee and reporter about. */
export interface WorkTaskChanges {
  title?: { from: string; to: string };
  priority?: { from: string; to: string };
  due_date?: { from: string | null; to: string | null };
}

/** One person's open work for the daily digest. */
export interface WorkDueDigest {
  userId: string;
  organizationId: string;
  overdue: WorkTask[];
  dueToday: WorkTask[];
  dueTomorrow: WorkTask[];
}

interface EmailDetail {
  label: string;
  value: string;
}

interface Content {
  title: string;
  message: string;
  event_type: NotificationEventType;
  details?: EmailDetail[];
  highlightText?: string;
  ctaLabel?: string;
  /** Where the button goes instead of the task itself */
  ctaPath?: string;
}

const EXCERPT_LENGTH = 160;
const DIGEST_ROWS = 10;

const PRIORITY_LABELS: Record<string, string> = {
  URGENT: 'Urgent',
  HIGH: 'High',
  MEDIUM: 'Medium',
  LOW: 'Low',
};

export const formatWorkDate = (date: string | null | undefined) => {
  if (!date) return 'None';
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime())
    ? date
    : d.toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      });
};

const priorityLabel = (p: string | null | undefined) =>
  (p && PRIORITY_LABELS[p]) ?? p ?? 'None';

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/**
 * Tells the people on a task about WORK changes that concern them, by email,
 * in-app and push. Each person can switch any event off in their notification
 * settings. Never notifies the person who made the change, and never throws:
 * a failed notification must not fail the request that caused it.
 */
@Injectable()
export class WorkNotificationService {
  private readonly logger = new Logger(WorkNotificationService.name);

  constructor(
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(WorkWorkflowStatus)
    private readonly statusRepo: Repository<WorkWorkflowStatus>,
    @Optional() private readonly notificationService?: NotificationService,
    @Optional()
    @InjectRepository(WorkProject)
    private readonly projectRepo?: Repository<WorkProject>,
  ) {}

  // ─── Task events ───────────────────────────────────────────────────────────

  /**
   * Tells the new assignee, and the previous one when the task was taken off
   * them. `previousAssigneeId` is undefined for a new task.
   */
  async taskAssigned(
    actor: WorkNotifyActor,
    current: WorkTask,
    previousAssigneeId?: string | null,
  ) {
    const task = { ...current };
    const assigneeId = task.assignee_id;
    const tellNew = !!assigneeId && assigneeId !== actor.actorId;
    const tellPrevious =
      !!previousAssigneeId &&
      previousAssigneeId !== assigneeId &&
      previousAssigneeId !== actor.actorId;
    // On a reassignment (not a new task) watchers hear about it too
    const watchersToTell =
      previousAssigneeId === undefined
        ? []
        : this.withoutActor(task.watcher_ids ?? [], actor).filter(
            (id) => id !== assigneeId && id !== previousAssigneeId,
          );
    if (!tellNew && !tellPrevious && watchersToTell.length === 0) return;
    await this.safely('taskAssigned', async () => {
      const actorName = await this.actorLabel(actor);
      const details = await this.taskDetails(task);
      if (tellNew) {
        await this.notify([assigneeId], task, {
          title: `${task.task_key} was assigned to you`,
          message: `${actorName} assigned you "${task.title}".`,
          event_type: NotificationEventType.WORK_TASK_ASSIGNED,
          details,
        });
      }
      if (tellPrevious) {
        const newName = assigneeId
          ? await this.userLabel(assigneeId)
          : 'no one';
        await this.notify([previousAssigneeId], task, {
          title: `${task.task_key} is no longer assigned to you`,
          message: `${actorName} reassigned "${task.title}" to ${newName}.`,
          event_type: NotificationEventType.WORK_TASK_UNASSIGNED,
          details,
        });
      }
      const watchers = await this.orgMembers(
        actor.organizationId,
        watchersToTell,
      );
      if (watchers.length > 0) {
        const newName = assigneeId
          ? await this.userLabel(assigneeId)
          : 'no one';
        await this.notify(watchers, task, {
          title: `${task.task_key} was reassigned`,
          message: `${actorName} reassigned "${task.title}" to ${newName}.`,
          event_type: NotificationEventType.WORK_TASK_UPDATED,
          details,
        });
      }
    });
  }

  async mentioned(
    actor: WorkNotifyActor,
    current: WorkTask,
    commentBody: string,
    userIds: string[],
  ) {
    const task = { ...current };
    const recipients = this.withoutActor(userIds, actor);
    if (recipients.length === 0) return;
    await this.safely('mentioned', async () => {
      const members = await this.orgMembers(actor.organizationId, recipients);
      if (members.length === 0) return;
      const actorName = await this.actorLabel(actor);
      await this.notify(members, task, {
        title: `${actorName} mentioned you on ${task.task_key}`,
        message: this.excerpt(mentionsToPlainText(commentBody)),
        event_type: NotificationEventType.WORK_MENTIONED,
      });
    });
  }

  /**
   * A new comment: tells the assignee and reporter. People mentioned in it
   * already get a mention notification, so they are left out here.
   */
  async commentAdded(
    actor: WorkNotifyActor,
    current: WorkTask,
    commentBody: string,
    mentionedIds: string[],
  ) {
    const task = { ...current };
    const mentioned = new Set(mentionedIds);
    const candidates = this.withoutActor(this.audienceIds(task), actor).filter(
      (id) => !mentioned.has(id),
    );
    if (candidates.length === 0) return;
    await this.safely('commentAdded', async () => {
      const recipients = await this.withActiveWatchers(task, candidates);
      if (recipients.length === 0) return;
      const actorName = await this.actorLabel(actor);
      await this.notify(recipients, task, {
        title: `${actorName} commented on ${task.task_key}`,
        message: this.excerpt(mentionsToPlainText(commentBody)),
        event_type: NotificationEventType.WORK_COMMENT_ADDED,
        details: [{ label: 'Task', value: task.title }],
      });
    });
  }

  async statusChanged(
    actor: WorkNotifyActor,
    current: WorkTask,
    fromStatusId: string | null,
  ) {
    // Copy first: automations may change the same task object after this call
    const task = { ...current };
    const candidates = this.withoutActor(this.audienceIds(task), actor);
    if (candidates.length === 0 || fromStatusId === task.status_id) return;
    await this.safely('statusChanged', async () => {
      const recipients = await this.withActiveWatchers(task, candidates);
      if (recipients.length === 0) return;
      const ids = [fromStatusId, task.status_id].filter(
        (id): id is string => !!id,
      );
      const statuses = await this.statusRepo.find({ where: { id: In(ids) } });
      const nameOf = (id: string | null) =>
        statuses.find((s) => s.id === id)?.name ?? 'a removed status';
      const by = actor.ruleName
        ? `Automation "${actor.ruleName}"`
        : await this.actorLabel(actor);
      await this.notify(recipients, task, {
        title: `${task.task_key} moved to ${nameOf(task.status_id)}`,
        message: `${by} moved "${task.title}" from ${nameOf(fromStatusId)} to ${nameOf(task.status_id)}.`,
        event_type: NotificationEventType.WORK_STATUS_CHANGED,
        details: await this.taskDetails(task),
      });
    });
  }

  /** Due date, priority or title changed: tells the assignee and reporter. */
  async taskUpdated(
    actor: WorkNotifyActor,
    current: WorkTask,
    changes: WorkTaskChanges,
  ) {
    const task = { ...current };
    const rows: EmailDetail[] = [];
    if (changes.title) {
      rows.push({
        label: 'Title',
        value: `${changes.title.from} → ${changes.title.to}`,
      });
    }
    if (changes.priority) {
      rows.push({
        label: 'Priority',
        value: `${priorityLabel(changes.priority.from)} → ${priorityLabel(changes.priority.to)}`,
      });
    }
    if (changes.due_date) {
      rows.push({
        label: 'Due date',
        value: `${formatWorkDate(changes.due_date.from)} → ${formatWorkDate(changes.due_date.to)}`,
      });
    }
    const candidates = this.withoutActor(this.audienceIds(task), actor);
    if (rows.length === 0 || candidates.length === 0) return;
    await this.safely('taskUpdated', async () => {
      const recipients = await this.withActiveWatchers(task, candidates);
      if (recipients.length === 0) return;
      const actorName = await this.actorLabel(actor);
      const what = rows.map((r) => r.label.toLowerCase()).join(', ');
      await this.notify(recipients, task, {
        title: `${task.task_key} was updated`,
        message: `${actorName} changed the ${what} of "${task.title}".`,
        event_type: NotificationEventType.WORK_TASK_UPDATED,
        details: rows,
      });
    });
  }

  /** Tasks were deleted: one message per assignee or reporter, not per task. */
  async tasksDeleted(actor: WorkNotifyActor, deleted: WorkTask[]) {
    const perUser = new Map<string, WorkTask[]>();
    for (const t of deleted) {
      for (const id of this.withoutActor(
        [t.assignee_id, t.reporter_id],
        actor,
      )) {
        perUser.set(id, [...(perUser.get(id) ?? []), t]);
      }
    }
    if (perUser.size === 0) return;
    await this.safely('tasksDeleted', async () => {
      const actorName = await this.actorLabel(actor);
      for (const [userId, tasks] of perUser) {
        const first = tasks[0];
        const single = tasks.length === 1;
        await this.notify([userId], first, {
          title: single
            ? `${first.task_key} was deleted`
            : `${tasks.length} tasks were deleted`,
          message: single
            ? `${actorName} deleted "${first.title}".`
            : `${actorName} deleted ${tasks.length} tasks you were assigned to or had reported.`,
          event_type: NotificationEventType.WORK_TASK_DELETED,
          details: tasks.slice(0, DIGEST_ROWS).map((t) => ({
            label: t.task_key,
            value: t.title,
          })),
          ctaLabel: 'Open project',
          ctaPath: `/work/${first.project_id}/board`,
        });
      }
    });
  }

  // ─── Sprint, intake and reminders ──────────────────────────────────────────

  /** Tells everyone with work in the sprint that it started. */
  async sprintStarted(
    actor: WorkNotifyActor,
    sprint: WorkSprint,
    tasks: WorkTask[],
  ) {
    await this.sprintNotice(actor, sprint, tasks, 'started', new Set());
  }

  /** Tells everyone with work in the sprint that it ended, and what rolled over. */
  async sprintCompleted(
    actor: WorkNotifyActor,
    sprint: WorkSprint,
    tasks: WorkTask[],
    rolledOverIds: Set<string>,
  ) {
    await this.sprintNotice(actor, sprint, tasks, 'completed', rolledOverIds);
  }

  /** A ticket arrived by email: tells the project owner. */
  async intakeReceived(
    project: WorkProject,
    current: WorkTask,
    from?: string | null,
  ) {
    const task = { ...current };
    if (!project.owner_id) return;
    await this.safely('intakeReceived', async () => {
      await this.notify([project.owner_id], task, {
        title: `New request in ${project.name}: ${task.task_key}`,
        message: `"${task.title}" arrived by email and is waiting in the Inbox.`,
        event_type: NotificationEventType.WORK_INTAKE_RECEIVED,
        details: [
          { label: 'Project', value: project.name },
          ...(from ? [{ label: 'From', value: from }] : []),
        ],
        ctaLabel: 'Open Inbox',
        ctaPath: `/work/${project.id}/triage?task=${task.id}`,
      });
    });
  }

  /** The daily digest of one person's overdue and soon-due work. */
  async dueDigest(digest: WorkDueDigest) {
    const { overdue, dueToday, dueTomorrow } = digest;
    const total = overdue.length + dueToday.length + dueTomorrow.length;
    if (total === 0) return;
    await this.safely('dueDigest', async () => {
      const summary = [
        overdue.length && `${overdue.length} overdue`,
        dueToday.length && `${dueToday.length} due today`,
        dueTomorrow.length && `${dueTomorrow.length} due tomorrow`,
      ]
        .filter(Boolean)
        .join(', ');
      const rows: EmailDetail[] = [
        ...overdue.map((t) => ({
          label: `${t.task_key} · overdue since ${formatWorkDate(t.due_date)}`,
          value: t.title,
        })),
        ...dueToday.map((t) => ({
          label: `${t.task_key} · due today`,
          value: t.title,
        })),
        ...dueTomorrow.map((t) => ({
          label: `${t.task_key} · due tomorrow`,
          value: t.title,
        })),
      ];
      const first = overdue[0] ?? dueToday[0] ?? dueTomorrow[0];
      await this.notify(
        [digest.userId],
        { ...first, organization_id: digest.organizationId } as WorkTask,
        {
          title:
            total === 1
              ? `${first.task_key} needs your attention`
              : `You have ${total} tasks that need attention`,
          message: `Your open work: ${summary}.`,
          event_type: NotificationEventType.WORK_DUE_REMINDER,
          details: rows.slice(0, DIGEST_ROWS),
          ctaLabel: 'Open my tasks',
          ctaPath: total === 1 ? undefined : '/work/my-tasks',
        },
      );
    });
  }

  // ─── helpers ───────────────────────────────────────────────────────────────

  private async sprintNotice(
    actor: WorkNotifyActor,
    sprint: WorkSprint,
    tasks: WorkTask[],
    kind: 'started' | 'completed',
    rolledOverIds: Set<string>,
  ) {
    const recipients = this.withoutActor(
      tasks.map((t) => t.assignee_id),
      actor,
    );
    if (recipients.length === 0) return;
    await this.safely(`sprint ${kind}`, async () => {
      const actorName = await this.actorLabel(actor);
      for (const userId of recipients) {
        const mine = tasks.filter((t) => t.assignee_id === userId);
        const rolled = mine.filter((t) => rolledOverIds.has(t.id)).length;
        const details: EmailDetail[] = [
          { label: 'Sprint', value: sprint.name },
          ...(sprint.goal ? [{ label: 'Goal', value: sprint.goal }] : []),
          ...(kind === 'started' && sprint.end_date
            ? [{ label: 'Ends', value: formatWorkDate(sprint.end_date) }]
            : []),
          { label: 'Your tasks', value: String(mine.length) },
          ...(kind === 'completed'
            ? [{ label: 'Moved back to backlog', value: String(rolled) }]
            : []),
        ];
        const message =
          kind === 'started'
            ? `${actorName} started the sprint. You have ${plural(mine.length, 'task', 'tasks')} in it.`
            : `${actorName} completed the sprint.` +
              (rolled
                ? ` ${plural(rolled, 'unfinished task', 'unfinished tasks')} of yours went back to the backlog.`
                : '');
        await this.notify(
          [userId],
          { ...mine[0], organization_id: sprint.organization_id } as WorkTask,
          {
            title: `Sprint "${sprint.name}" ${kind}`,
            message,
            event_type:
              kind === 'started'
                ? NotificationEventType.WORK_SPRINT_STARTED
                : NotificationEventType.WORK_SPRINT_COMPLETED,
            details,
            ctaLabel: 'Open backlog',
            ctaPath: `/work/${sprint.project_id}/backlog`,
          },
        );
      }
    });
  }

  /** Assignee, reporter and watchers of a task. */
  private audienceIds(task: WorkTask): Array<string | null> {
    return [task.assignee_id, task.reporter_id, ...(task.watcher_ids ?? [])];
  }

  /**
   * Keeps the assignee and reporter, and only those watchers who are still
   * active members of the organisation (someone may have left since).
   */
  private async withActiveWatchers(task: WorkTask, ids: string[]) {
    const core = new Set(
      [task.assignee_id, task.reporter_id].filter((id): id is string => !!id),
    );
    const watcherIds = ids.filter((id) => !core.has(id));
    if (watcherIds.length === 0) return ids;
    const active = new Set(
      await this.orgMembers(task.organization_id, watcherIds),
    );
    return ids.filter((id) => core.has(id) || active.has(id));
  }

  private withoutActor(ids: Array<string | null>, actor: WorkNotifyActor) {
    return [
      ...new Set(
        ids.filter((id): id is string => !!id && id !== actor.actorId),
      ),
    ];
  }

  private async orgMembers(organizationId: string, ids: string[]) {
    const users = await this.userRepo.find({
      where: {
        id: In(ids),
        organization_id: organizationId,
        status: Status.ACTIVE,
      },
      select: ['id'],
    });
    return users.map((u) => u.id);
  }

  /**
   * Project, status, priority and due date rows for the email. Lookups are
   * best-effort: if one fails the notification still goes out without it.
   */
  private async taskDetails(task: WorkTask): Promise<EmailDetail[]> {
    const lookup = async <T>(run: () => Promise<T> | undefined) => {
      try {
        return (await run()) ?? null;
      } catch {
        return null;
      }
    };
    const [project, status] = await Promise.all([
      lookup(() =>
        this.projectRepo?.findOne({ where: { id: task.project_id } }),
      ),
      lookup(() =>
        task.status_id
          ? this.statusRepo.findOne({ where: { id: task.status_id } })
          : undefined,
      ),
    ]);
    return [
      ...(project?.name ? [{ label: 'Project', value: project.name }] : []),
      ...(status?.name ? [{ label: 'Status', value: status.name }] : []),
      { label: 'Priority', value: priorityLabel(task.priority) },
      { label: 'Due date', value: formatWorkDate(task.due_date) },
    ];
  }

  /** Sends to each person on every channel (email, in-app, push). */
  private async notify(userIds: string[], task: WorkTask, content: Content) {
    const service = this.notificationService;
    if (!service || userIds.length === 0) return;
    const path =
      content.ctaPath ?? `/work/${task.project_id}/board?task=${task.id}`;
    const metadata = {
      event_type: content.event_type,
      category: 'Work',
      project_id: task.project_id,
      task_id: content.ctaPath ? undefined : task.id,
      task_key: content.ctaPath ? undefined : task.task_key,
      details: content.details,
      highlightText: content.highlightText,
      ctaLabel: content.ctaLabel ?? 'Open task',
      ctaUrl: `${service.getFrontendUrl()}${path}`,
    };
    await Promise.allSettled(
      userIds.map((userId) =>
        service.broadcastAllChannels({
          user_id: userId,
          organization_id: task.organization_id,
          title: content.title,
          message: content.message,
          event_type: content.event_type,
          metadata,
        }),
      ),
    );
  }

  private async actorLabel(actor: WorkNotifyActor) {
    return this.userLabel(actor.actorId, 'Someone');
  }

  private async userLabel(userId: string, fallback = 'someone else') {
    const user = await this.userRepo.findOne({
      where: { id: userId },
      select: ['id', 'first_name', 'last_name', 'email'],
    });
    if (!user) return fallback;
    return (
      `${user.first_name ?? ''} ${user.last_name ?? ''}`.trim() ||
      user.email ||
      fallback
    );
  }

  private excerpt(text: string) {
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length > EXCERPT_LENGTH
      ? `${flat.slice(0, EXCERPT_LENGTH)}…`
      : flat;
  }

  private async safely(label: string, run: () => Promise<void>) {
    try {
      await run();
    } catch (err) {
      this.logger.warn(
        `WORK notification "${label}" failed (non-fatal): ${(err as Error).message}`,
      );
    }
  }
}
