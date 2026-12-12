import {
  Entity,
  Column,
  Index,
  ManyToOne,
  JoinColumn,
  OneToMany,
} from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { App } from 'src/modules/app/entities/app.entity';
import { RoleApp } from './role-app.entity';

@Entity('role')
@Index(['name', 'app_id', 'organization_id'], { unique: true })
export class Role extends BaseEntity {
  @Column({ type: 'varchar', length: 255 })
  name: string;

  @Column({ type: 'uuid' })
  app_id: string;

  @ManyToOne(() => App, { eager: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'app_id' })
  app: App;

  @OneToMany(() => RoleApp, (ra) => ra.role)
  roleApps: RoleApp[];

  @Column({ type: 'boolean', default: false })
  is_system_role: boolean;

  @Column({ type: 'boolean', default: false })
  is_default: boolean;
}
