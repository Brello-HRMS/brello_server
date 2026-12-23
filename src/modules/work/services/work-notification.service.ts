import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Status } from '../../../common/enums';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';
import { NotificationType } from '../../../common/enums/notification-type.enum';
import { NotificationService } from '../../notification/services/notification.service';
import { User } from '../../user/entities/user.entity';
import { WorkTask } from '../entities/work-task.entity';
import { WorkWorkflowStatus } from '../entities/work-workflow-status.entity';
import { mentionsToPlainText } from '../utils/work-mentions';

/** Who caused the change. A rule's name is set when an automation did it. */
export interface WorkNotifyActor {
  organizationId: string;
  actorId: string;
  ruleName?: string;
}

const EXCERPT_LENGTH = 160;

/**
 * Tells people about WORK changes that concern them: a task assigned to them,
 * a mention in a comment, or a status change on a task they own or reported.
 * Never notifies the person who made the change, and never throws: a failed
 * notification must not fail the request that caused it.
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
  ) {}

  async taskAssigned(actor: WorkNotifyActor, current: WorkTask) {
    const task = { ...current };
    const assigneeId = task.assignee_id;
    if (!assigneeId || assigneeId === actor.actorId) return;
    await this.safely('taskAssigned', async () => {
      const actorName = await this.actorLabel(actor);
      await this.notify(
        [assigneeId],
        {
          title: `${task.task_key} was assigned to you`,
          message: `${actorName} assigned you "${task.title}".`,
          event_type: NotificationEventType.WORK_TASK_ASSIGNED,
          channels: 'all',
        },
        task,
      );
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
      // Only people in the same organisation can be notified
      const users = await this.userRepo.find({
        where: {
          id: In(recipients),
          organization_id: actor.organizationId,
          status: Status.ACTIVE,
        },
        select: ['id'],
      });
      if (users.length === 0) return;
      const actorName = await this.actorLabel(actor);
      await this.notify(
        users.map((u) => u.id),
        {
          title: `${actorName} mentioned you on ${task.task_key}`,
          message: this.excerpt(mentionsToPlainText(commentBody)),
          event_type: NotificationEventType.WORK_MENTIONED,
          channels: 'all',
        },
        task,
      );
    });
  }

  async statusChanged(
    actor: WorkNotifyActor,
    current: WorkTask,
    fromStatusId: string | null,
  ) {
    // Copy first: automations may change the same task object after this call
    const task = { ...current };
    const recipients = this.withoutActor(
      [task.assignee_id, task.reporter_id],
      actor,
    );
    if (recipients.length === 0 || fromStatusId === task.status_id) return;
    await this.safely('statusChanged', async () => {
      const ids = [fromStatusId, task.status_id].filter(
        (id): id is string => !!id,
      );
      const statuses = await this.statusRepo.find({ where: { id: In(ids) } });
      const nameOf = (id: string | null) =>
        statuses.find((s) => s.id === id)?.name ?? 'a removed status';
      const by = actor.ruleName
        ? `Automation "${actor.ruleName}"`
        : await this.actorLabel(actor);
      await this.notify(
        recipients,
        {
          title: `${task.task_key} moved to ${nameOf(task.status_id)}`,
          message: `${by} moved "${task.title}" from ${nameOf(fromStatusId)} to ${nameOf(task.status_id)}.`,
          event_type: NotificationEventType.WORK_STATUS_CHANGED,
          // Status changes are frequent: in-app and push only, no email
          channels: 'in_app_push',
        },
        task,
      );
    });
  }

  // ─── helpers ───────────────────────────────────────────────────────────────

  private withoutActor(ids: Array<string | null>, actor: WorkNotifyActor) {
    return [
      ...new Set(
        ids.filter((id): id is string => !!id && id !== actor.actorId),
      ),
    ];
  }

  private async notify(
    userIds: string[],
    content: {
      title: string;
      message: string;
      event_type: NotificationEventType;
      channels: 'all' | 'in_app_push';
    },
    task: WorkTask,
  ) {
    const service = this.notificationService;
    if (!service) return;
    const metadata = {
      event_type: content.event_type,
      category: 'Work',
      project_id: task.project_id,
      task_id: task.id,
      task_key: task.task_key,
      ctaLabel: 'Open task',
      ctaUrl: `${service.getFrontendUrl()}/work/${task.project_id}/board?task=${task.id}`,
    };
    await Promise.allSettled(
      userIds.map((userId) => {
        const base = {
          user_id: userId,
          organization_id: task.organization_id,
          title: content.title,
          message: content.message,
          event_type: content.event_type,
          metadata,
        };
        if (content.channels === 'all') {
          return service.broadcastAllChannels(base);
        }
        return Promise.allSettled([
          service.send({ ...base, type: NotificationType.IN_APP }),
          service.send({ ...base, type: NotificationType.PUSH }),
        ]);
      }),
    );
  }

  private async actorLabel(actor: WorkNotifyActor) {
    const user = await this.userRepo.findOne({
      where: { id: actor.actorId },
      select: ['id', 'first_name', 'last_name', 'email'],
    });
    if (!user) return 'Someone';
    return (
      `${user.first_name ?? ''} ${user.last_name ?? ''}`.trim() ||
      user.email ||
      'Someone'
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
