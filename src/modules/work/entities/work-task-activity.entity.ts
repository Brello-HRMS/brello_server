import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

@Entity('work_task_activities')
@Index(['organization_id', 'task_id', 'created_at'])
export class WorkTaskActivity extends BaseEntity {
  @Column({ type: 'uuid' })
  task_id: string;

  @Column({ type: 'uuid' })
  actor_id: string;

  @Column({ type: 'varchar', length: 60 })
  action: string;

  @Column({ type: 'varchar', length: 80, nullable: true })
  field_name: string | null;

  @Column({ type: 'text', nullable: true })
  old_value: string | null;

  @Column({ type: 'text', nullable: true })
  new_value: string | null;
}
