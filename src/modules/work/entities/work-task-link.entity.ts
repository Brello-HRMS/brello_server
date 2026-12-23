import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

export type WorkLinkType =
  | 'BLOCKS'
  | 'IS_BLOCKED_BY'
  | 'RELATES_TO'
  | 'DUPLICATES';

@Entity('work_task_links')
@Index(['organization_id', 'source_task_id'])
@Index(['organization_id', 'target_task_id'])
export class WorkTaskLink extends BaseEntity {
  @Column({ type: 'uuid' })
  project_id: string;

  @Column({ type: 'uuid' })
  source_task_id: string;

  @Column({ type: 'uuid' })
  target_task_id: string;

  @Column({ type: 'varchar', length: 24, default: 'BLOCKS' })
  link_type: WorkLinkType;
}
