import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import type { WorkTaskPriority, WorkTaskType } from './work-task.entity';

/**
 * A reusable task preset for one project. `description` (from BaseEntity)
 * holds the task description; `sub_items` the titles of sub-items to create.
 */
@Entity('work_task_templates')
@Index('IDX_work_templates_org_proj', ['organization_id', 'project_id'])
export class WorkTaskTemplate extends BaseEntity {
  @Column({ type: 'uuid' })
  project_id: string;

  @Column({ type: 'uuid' })
  owner_id: string;

  /** What the template is called in the picker, e.g. "Release checklist". */
  @Column({ type: 'varchar', length: 80 })
  name: string;

  /** Title given to tasks created from it. */
  @Column({ type: 'varchar', length: 255 })
  title: string;

  @Column({ type: 'varchar', length: 24, default: 'TASK' })
  task_type: WorkTaskType;

  @Column({ type: 'varchar', length: 20, default: 'MEDIUM' })
  priority: WorkTaskPriority;

  @Column({ type: 'int', nullable: true })
  story_points: number | null;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  labels: string[];

  @Column({ type: 'jsonb', default: () => "'[]'" })
  sub_items: string[];
}
