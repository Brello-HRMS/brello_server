import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

@Entity('work_time_logs')
@Index(['organization_id', 'task_id'])
export class WorkTimeLog extends BaseEntity {
  @Column({ type: 'uuid' })
  project_id: string;

  @Column({ type: 'uuid' })
  task_id: string;

  @Column({ type: 'uuid' })
  user_id: string;

  @Column({ type: 'int' })
  minutes: number;

  @Column({ type: 'boolean', default: true })
  is_billable: boolean;

  @Column({ type: 'text', nullable: true })
  note: string | null;

  @Column({ type: 'date' })
  logged_date: string;
}
