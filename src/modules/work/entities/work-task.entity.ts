import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

export type WorkTaskType = 'EPIC' | 'STORY' | 'TASK' | 'BUG' | 'SUB_ITEM';
export type WorkTaskPriority = 'URGENT' | 'HIGH' | 'MEDIUM' | 'LOW';

@Entity('work_tasks')
@Index(['organization_id', 'project_id', 'status_id'])
@Index(['organization_id', 'assignee_id'])
// Named so the migration and TypeORM sync agree on them
@Index('IDX_work_tasks_org_sprint', ['organization_id', 'sprint_id'])
@Index('IDX_work_tasks_parent', ['parent_task_id'])
@Index('IDX_work_tasks_org_epic', ['organization_id', 'epic_id'])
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
}
