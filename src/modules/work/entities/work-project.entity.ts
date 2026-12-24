import { Column, Entity, Index } from 'typeorm';
import type {
  WorkPriorityDef,
  WorkTabSettings,
  WorkTypeDef,
} from '../utils/work-schema';
import { BaseEntity } from '../../../common/entities/base.entity';

@Entity('work_projects')
@Index(['organization_id', 'key_prefix'])
// One active project per prefix in an organisation
@Index('UQ_work_projects_org_key_prefix', ['organization_id', 'key_prefix'], {
  unique: true,
  where: `"status" = 'ACTIVE'`,
})
export class WorkProject extends BaseEntity {
  @Column({ type: 'varchar', length: 120 })
  name: string;

  @Column({ type: 'varchar', length: 12 })
  key_prefix: string;

  /** Prefixes this project used before a rename, so old keys still open */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  previous_key_prefixes: string[];

  @Column({ type: 'uuid' })
  owner_id: string;

  @Column({ type: 'varchar', length: 24, default: '#6d28d9' })
  color: string;

  @Column({ type: 'varchar', length: 32, default: 'ON_TRACK' })
  health_status: 'ON_TRACK' | 'AT_RISK' | 'OFF_TRACK';

  @Column({ type: 'int', default: 0 })
  task_seq: number;

  @Column({ type: 'varchar', length: 64, nullable: true })
  inbound_email_token: string | null;

  /** Sprints mode: backlog, sprints and story points. Off = simple board. */
  @Column({ type: 'boolean', default: true })
  sprints_enabled: boolean;

  /**
   * Per-person weekly limit for the workload view: story points in Sprints
   * mode, number of tasks in Simple mode.
   */
  @Column({ type: 'int', default: 10 })
  workload_capacity: number;

  /**
   * Client project (projects.id) this board's time feeds into. When set, time
   * logged on a task also becomes a draft timesheet entry on that project.
   */
  @Column({ type: 'uuid', nullable: true })
  client_project_id: string | null;

  /** Custom task types; null = the defaults in utils/work-schema */
  @Column({ type: 'jsonb', nullable: true })
  task_types: WorkTypeDef[] | null;

  /** Custom priorities, highest first; null = the defaults */
  @Column({ type: 'jsonb', nullable: true })
  priorities: WorkPriorityDef[] | null;

  /** Hidden / ordered tabs and the default tab; null = all tabs, Board first */
  @Column({ type: 'jsonb', nullable: true })
  tab_settings: WorkTabSettings | null;
}
