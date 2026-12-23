import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

@Entity('work_task_comments')
@Index(['organization_id', 'task_id', 'created_at'])
export class WorkTaskComment extends BaseEntity {
  @Column({ type: 'uuid' })
  task_id: string;

  @Column({ type: 'uuid' })
  author_id: string;

  @Column({ type: 'text' })
  body: string;

  @Column({ type: 'boolean', default: false })
  is_internal: boolean;
}
