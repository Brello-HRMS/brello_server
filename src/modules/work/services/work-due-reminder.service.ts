import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, LessThanOrEqual, Not, Repository } from 'typeorm';
import { Status } from '../../../common/enums';
import { RunOnce } from '../../../common/cron/run-once.decorator';
import { WorkTask } from '../entities/work-task.entity';
import { WorkWorkflowStatus } from '../entities/work-workflow-status.entity';
import { addDaysIso } from '../utils/recurrence';
import {
  WorkDueDigest,
  WorkNotificationService,
} from './work-notification.service';

/** Brello's teams work in India; "today" for due dates is an IST day. */
const REMINDER_TIME_ZONE = 'Asia/Kolkata';

/** Today's date (YYYY-MM-DD) in the reminder time zone. */
export const reminderToday = (now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: REMINDER_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);

/**
 * Groups open tasks into one digest per assignee: overdue, due today and due
 * tomorrow. Tasks in a Done status are left out.
 */
export const buildDueDigests = (
  tasks: WorkTask[],
  doneStatusIds: Set<string>,
  today: string,
): WorkDueDigest[] => {
  const tomorrow = addDaysIso(today, 1);
  const byUser = new Map<string, WorkDueDigest>();
  for (const task of tasks) {
    if (!task.assignee_id || !task.due_date) continue;
    if (doneStatusIds.has(task.status_id)) continue;
    const due = task.due_date.slice(0, 10);
    const key = `${task.organization_id}:${task.assignee_id}`;
    const digest = byUser.get(key) ?? {
      userId: task.assignee_id,
      organizationId: task.organization_id,
      overdue: [],
      dueToday: [],
      dueTomorrow: [],
    };
    if (due < today) digest.overdue.push(task);
    else if (due === today) digest.dueToday.push(task);
    else if (due === tomorrow) digest.dueTomorrow.push(task);
    else continue;
    byUser.set(key, digest);
  }
  for (const d of byUser.values()) {
    d.overdue.sort((a, b) => a.due_date!.localeCompare(b.due_date!));
  }
  return [...byUser.values()];
};

/**
 * Every morning, emails each person one summary of their overdue work and
 * what is due today or tomorrow. Runs once across server instances.
 */
@Injectable()
export class WorkDueReminderService {
  private readonly logger = new Logger(WorkDueReminderService.name);

  constructor(
    @InjectRepository(WorkTask)
    private readonly taskRepo: Repository<WorkTask>,
    @InjectRepository(WorkWorkflowStatus)
    private readonly statusRepo: Repository<WorkWorkflowStatus>,
    private readonly notifier: WorkNotificationService,
  ) {}

  @Cron('0 9 * * *', {
    name: 'work-due-reminders',
    timeZone: REMINDER_TIME_ZONE,
  })
  @RunOnce('WorkDueReminderService.sendDailyDigests')
  async sendDailyDigests() {
    const sent = await this.sendDigests(reminderToday());
    if (sent) this.logger.log(`Sent ${sent} WORK due-date digests.`);
  }

  /** Sends the digests for `today`; returns how many people got one. */
  async sendDigests(today: string): Promise<number> {
    const tasks = await this.taskRepo.find({
      where: {
        status: Status.ACTIVE,
        is_triage: false,
        assignee_id: Not(IsNull()),
        due_date: LessThanOrEqual(addDaysIso(today, 1)),
      },
      select: [
        'id',
        'project_id',
        'task_key',
        'title',
        'status_id',
        'assignee_id',
        'due_date',
        'organization_id',
      ],
    });
    if (tasks.length === 0) return 0;

    const statusIds = [...new Set(tasks.map((t) => t.status_id))];
    const doneStatuses = await this.statusRepo.find({
      where: { id: In(statusIds), category: 'DONE' },
      select: ['id'],
    });
    const digests = buildDueDigests(
      tasks,
      new Set(doneStatuses.map((s) => s.id)),
      today,
    );
    for (const digest of digests) {
      await this.notifier.dueDigest(digest);
    }
    return digests.length;
  }
}
