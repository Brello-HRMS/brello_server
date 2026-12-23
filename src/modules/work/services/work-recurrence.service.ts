import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThanOrEqual, Repository } from 'typeorm';
import { Status } from '../../../common/enums';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { WorkTask } from '../entities/work-task.entity';
import {
  addDaysIso,
  daysBetweenIso,
  nextOccurrence,
} from '../utils/recurrence';
import { utcToday } from './work-burndown.service';
import { WorkService } from './work.service';
import { RunOnce } from '../../../common/cron/run-once.decorator';

/** Most series handled in one run; the rest wait for the next run. */
const BATCH_SIZE = 500;

/**
 * Creates the next copy of each repeating task when its occurrence date
 * arrives. Every copy is claimed with a conditional update first, so two
 * server instances (or a retried run) never create the same copy twice.
 */
@Injectable()
export class WorkRecurrenceService {
  private readonly logger = new Logger(WorkRecurrenceService.name);

  constructor(
    @InjectRepository(WorkTask)
    private readonly taskRepo: Repository<WorkTask>,
    private readonly workService: WorkService,
  ) {}

  @Cron('15 0 * * *', { name: 'work-recurring-tasks', timeZone: 'UTC' })
  @RunOnce('WorkRecurrenceService.handleNightly')
  async handleNightly() {
    const created = await this.createDueCopies(utcToday());
    if (created) this.logger.log(`Created ${created} recurring task copies.`);
  }

  /** Creates copies for every series due on or before `today`. */
  async createDueCopies(today: string): Promise<number> {
    const due = await this.taskRepo.find({
      where: {
        recurrence_next_date: LessThanOrEqual(today),
        status: Status.ACTIVE,
      },
      order: { recurrence_next_date: 'ASC' },
      take: BATCH_SIZE,
    });
    let created = 0;
    for (const template of due) {
      try {
        if (await this.createCopy(template, today)) created++;
      } catch (err) {
        this.logger.error(
          `Recurring copy of task ${template.id} failed: ${(err as Error).message}`,
        );
      }
    }
    return created;
  }

  /**
   * Creates one copy due on the series' pending occurrence and moves the
   * series to its next occurrence after today (missed days are not
   * back-filled). Returns null when another run already claimed it.
   */
  async createCopy(
    template: WorkTask,
    today: string,
  ): Promise<WorkTask | null> {
    const occurrence = template.recurrence_next_date;
    const rule = template.recurrence;
    if (!occurrence) return null;
    const next = rule
      ? nextOccurrence(rule, occurrence > today ? occurrence : today)
      : null;

    const claim = await this.taskRepo
      .createQueryBuilder()
      .update(WorkTask)
      .set({ recurrence_next_date: next })
      .where('id = :id AND recurrence_next_date = :occurrence', {
        id: template.id,
        occurrence,
      })
      .execute();
    if (!claim.affected || !rule) return null;

    // Copies are created on behalf of the person who set up the series.
    const actor: LoggedInUser = {
      userId: template.reporter_id,
      organizationId: template.organization_id,
      enterpriseId: template.enterprise_id,
      appId: '',
      isPlatformAdmin: false,
    };
    const span =
      template.start_date && template.due_date
        ? daysBetweenIso(
            template.start_date.slice(0, 10),
            template.due_date.slice(0, 10),
          )
        : null;

    const copy = await this.workService.createTask(actor, template.project_id, {
      title: template.title,
      description: template.description ?? '',
      task_type: template.task_type,
      priority: template.priority,
      assignee_id: template.assignee_id,
      epic_id: template.epic_id,
      story_points: template.story_points,
      labels: template.labels,
      custom_values: template.custom_values,
      due_date: occurrence,
      start_date: span !== null ? addDaysIso(occurrence, -span) : null,
    });
    await this.taskRepo.update(copy.id, { recurrence_source_id: template.id });
    copy.recurrence_source_id = template.id;

    const subItems = await this.taskRepo.find({
      where: {
        parent_task_id: template.id,
        organization_id: template.organization_id,
        status: Status.ACTIVE,
      },
      order: { created_at: 'ASC' },
    });
    for (const sub of subItems) {
      await this.workService.createTask(actor, template.project_id, {
        title: sub.title,
        description: sub.description ?? '',
        parent_task_id: copy.id,
        priority: sub.priority,
        assignee_id: sub.assignee_id,
        story_points: sub.story_points,
        labels: sub.labels,
      });
    }
    return copy;
  }
}
