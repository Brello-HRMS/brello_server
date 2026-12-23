import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

export type WorkStatusCategory = 'TODO' | 'IN_PROGRESS' | 'DONE' | 'BLOCKED';

@Entity('work_workflow_statuses')
@Index(['organization_id', 'project_id', 'position'])
export class WorkWorkflowStatus extends BaseEntity {
  @Column({ type: 'uuid' })
  project_id: string;

  @Column({ type: 'varchar', length: 80 })
  name: string;

  @Column({ type: 'varchar', length: 24, default: 'TODO' })
  category: WorkStatusCategory;

  @Column({ type: 'varchar', length: 24, default: '#6366f1' })
  color: string;

  @Column({ type: 'int', default: 0 })
  position: number;

  @Column({ type: 'int', nullable: true })
  wip_limit: number | null;

  @Column({ type: 'boolean', default: false })
  is_default: boolean;

  @Column({ type: 'jsonb', nullable: true })
  allowed_next_status_ids: string[] | null;

  @Column({ type: 'boolean', default: false })
  require_resolution: boolean;
}
