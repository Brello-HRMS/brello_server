import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

/** Saved layout keys; see WorkUserPreferencesDto */
export interface WorkUserPrefs {
  card_fields?: string[];
  board_group?: string;
  list_group?: string;
  list_sort?: string;
  list_columns?: Array<{ key: string; width?: number }>;
  default_tab?: string;
}

/** One person's layout for one project (follows them across devices). */
@Entity('work_user_preferences')
@Index('UQ_work_user_prefs_user_project', ['user_id', 'project_id'], {
  unique: true,
})
export class WorkUserPreference extends BaseEntity {
  @Column({ type: 'uuid' })
  user_id: string;

  @Column({ type: 'uuid' })
  project_id: string;

  @Column({ type: 'jsonb', default: () => "'{}'" })
  prefs: WorkUserPrefs;
}
