import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

export type WorkSprintStatus = 'PLANNED' | 'ACTIVE' | 'COMPLETED';

@Entity('work_sprints')
@Index(['organization_id', 'project_id', 'status'])
export class WorkSprint extends BaseEntity {
  @Column({ type: 'uuid' })
  project_id: string;

  @Column({ type: 'varchar', length: 120 })
  name: string;

  @Column({ type: 'text', nullable: true })
  goal: string | null;

  @Column({ type: 'date', nullable: true })
  start_date: string | null;

  @Column({ type: 'date', nullable: true })
  end_date: string | null;

  @Column({ type: 'varchar', length: 24, default: 'PLANNED' })
  sprint_status: WorkSprintStatus;

  @Column({ type: 'int', default: 0 })
  completed_points: number;
}
