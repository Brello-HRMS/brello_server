import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

/**
 * A sprint's scope on one day, used for the burndown chart. There is at most
 * one row per sprint per day; later recordings on the same day overwrite it,
 * so the row holds the end-of-day state.
 */
@Entity('work_sprint_snapshots')
@Index(['sprint_id', 'snapshot_date'], { unique: true })
@Index(['organization_id', 'project_id'])
export class WorkSprintSnapshot extends BaseEntity {
  @Column({ type: 'uuid' })
  sprint_id: string;

  @Column({ type: 'uuid' })
  project_id: string;

  /** Calendar day (UTC) the numbers describe */
  @Column({ type: 'date' })
  snapshot_date: string;

  /** Story points in the sprint; tasks without points count as 1 */
  @Column({ type: 'int', default: 0 })
  total_points: number;

  /** Points not yet in a Done-category status */
  @Column({ type: 'int', default: 0 })
  remaining_points: number;

  @Column({ type: 'int', default: 0 })
  total_tasks: number;

  @Column({ type: 'int', default: 0 })
  remaining_tasks: number;
}
