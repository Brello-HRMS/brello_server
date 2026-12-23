import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

export type WorkFieldType =
  | 'TEXT'
  | 'NUMBER'
  | 'SELECT'
  | 'MULTI_SELECT'
  | 'DATE'
  | 'BOOLEAN'
  | 'URL';

@Entity('work_custom_field_definitions')
@Index(['organization_id', 'project_id', 'position'])
export class WorkCustomFieldDefinition extends BaseEntity {
  @Column({ type: 'uuid' })
  project_id: string;

  @Column({ type: 'varchar', length: 64 })
  key: string;

  @Column({ type: 'varchar', length: 100 })
  label: string;

  @Column({ type: 'varchar', length: 24, default: 'TEXT' })
  field_type: WorkFieldType;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  options: Array<{ label: string; value: string; color?: string }>;

  @Column({ type: 'boolean', default: false })
  is_required: boolean;

  @Column({ type: 'boolean', default: true })
  show_on_card: boolean;

  @Column({ type: 'int', default: 0 })
  position: number;
}
