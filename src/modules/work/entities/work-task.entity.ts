import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import type { WorkRecurrence } from '../utils/recurrence';

/**
 * A key from the project's task types (EPIC and SUB_ITEM are built in), see
 * utils/work-schema.
 */
export type WorkTaskType = string;
/** A key from the project's priorities */
export type WorkTaskPriority = string;

@Entity('work_tasks')
@Index(['organization_id', 'project_id', 'status_id'])
@Index(['organization_id', 'assignee_id'])
// Named so the migration and TypeORM sync agree on them
@Index('IDX_work_tasks_org_sprint', ['organization_id', 'sprint_id'])
@Index('IDX_work_tasks_parent', ['parent_task_id'])
@Index('IDX_work_tasks_org_task_key', ['organization_id', 'task_key'])
@Index('IDX_work_tasks_org_epic', ['organization_id', 'epic_id'])
@Index('IDX_work_tasks_recurrence_due', ['recurrence_next_date'], {
  where: '"recurrence_next_date" IS NOT NULL',
})
export class WorkTask extends BaseEntity {
  @Column({ type: 'uuid' })
  project_id: string;

  @Column({ type: 'varchar', length: 32 })
  task_key: string;

  @Column({ type: 'uuid', nullable: true })
  parent_task_id: string | null;

  @Column({ type: 'uuid', nullable: true })
  sprint_id: string | null;

  @Column({ type: 'uuid', nullable: true })
  epic_id: string | null;

  @Column({ type: 'uuid' })
  status_id: string;

  @Column({ type: 'varchar', length: 24, default: 'TASK' })
  task_type: WorkTaskType;

  @Column({ type: 'varchar', length: 255 })
  title: string;

  @Column({ type: 'varchar', length: 20, default: 'MEDIUM' })
  priority: WorkTaskPriority;

  @Column({ type: 'uuid', nullable: true })
  assignee_id: string | null;

  @Column({ type: 'uuid' })
  reporter_id: string;

  @Column({ type: 'date', nullable: true })
  start_date: string | null;

  @Column({ type: 'date', nullable: true })
  due_date: string | null;

  @Column({ type: 'int', nullable: true })
  story_points: number | null;

  @Column({ type: 'int', default: 0 })
  logged_minutes: number;

  @Column({ type: 'varchar', length: 64, nullable: true })
  resolution: string | null;

  @Column({ type: 'boolean', default: false })
  is_triage: boolean;

  @Column({ type: 'double precision', default: 0 })
  position: number;

  @Column({ type: 'boolean', default: false })
  is_flagged: boolean;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  labels: string[];

  @Column({ type: 'jsonb', default: () => "'{}'" })
  custom_values: Record<string, unknown>;

  /** Repeat rule; set on the task the series is created from. */
  @Column({ type: 'jsonb', nullable: true })
  recurrence: WorkRecurrence | null;

  /** Due date of the next copy the nightly job will create; null when none. */
  @Column({ type: 'date', nullable: true })
  recurrence_next_date: string | null;

  /** People who asked to be told about this task's changes (user ids). */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  watcher_ids: string[];

  /** On a generated copy: the task whose repeat rule created it. */
  @Column({ type: 'uuid', nullable: true })
  recurrence_source_id: string | null;
}
