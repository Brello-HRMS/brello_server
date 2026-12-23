import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

@Entity('work_saved_filters')
@Index(['organization_id', 'project_id'])
export class WorkSavedFilter extends BaseEntity {
  @Column({ type: 'uuid' })
  project_id: string;

  @Column({ type: 'uuid' })
  owner_id: string;

  @Column({ type: 'varchar', length: 80 })
  name: string;

  @Column({ type: 'varchar', length: 255 })
  query: string;

  /** Shared filters are visible to everyone in the project; others only to their owner. */
  @Column({ type: 'boolean', default: false })
  is_shared: boolean;
}
