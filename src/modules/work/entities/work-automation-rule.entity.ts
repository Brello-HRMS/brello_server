import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

export type WorkAutomationTrigger =
  | 'ON_STATUS_CHANGE'
  | 'ON_TASK_CREATED'
  | 'ON_ALL_SUBITEMS_DONE';

@Entity('work_automation_rules')
@Index(['organization_id', 'project_id'])
export class WorkAutomationRule extends BaseEntity {
  @Column({ type: 'uuid' })
  project_id: string;

  @Column({ type: 'varchar', length: 120 })
  name: string;

  @Column({ type: 'varchar', length: 40 })
  trigger_type: WorkAutomationTrigger;

  @Column({ type: 'jsonb', default: () => "'{}'" })
  conditions: Record<string, unknown>;

  @Column({ type: 'jsonb', default: () => "'{}'" })
  actions: Record<string, unknown>;

  @Column({ type: 'boolean', default: true })
  is_enabled: boolean;
}
