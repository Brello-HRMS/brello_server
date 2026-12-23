import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

@Entity('work_space_pages')
@Index(['organization_id', 'project_id'])
export class WorkSpacePage extends BaseEntity {
  @Column({ type: 'uuid' })
  project_id: string;

  @Column({ type: 'uuid', nullable: true })
  parent_page_id: string | null;

  @Column({ type: 'varchar', length: 180 })
  title: string;

  @Column({ type: 'text', default: '' })
  content: string;

  @Column({ type: 'uuid' })
  author_id: string;

  @Column({ type: 'boolean', default: false })
  is_verified: boolean;

  /** Order among pages with the same parent (fractional, so a move updates one row) */
  @Column({ type: 'double precision', default: 0 })
  position: number;
}
