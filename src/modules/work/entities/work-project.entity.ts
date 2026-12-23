import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

@Entity('work_projects')
@Index(['organization_id', 'key_prefix'])
export class WorkProject extends BaseEntity {
  @Column({ type: 'varchar', length: 120 })
  name: string;

  @Column({ type: 'varchar', length: 12 })
  key_prefix: string;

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
   * Client project (projects.id) this board's time feeds into. When set, time
   * logged on a task also becomes a draft timesheet entry on that project.
   */
  @Column({ type: 'uuid', nullable: true })
  client_project_id: string | null;
}
