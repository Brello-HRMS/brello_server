import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  Index,
} from 'typeorm';
import { Project } from './project.entity';
import { User } from '../../user/entities/user.entity';

@Entity('project_team_mappings')
@Index('IDX_project_team_user', ['user_id'])
@Index('IDX_project_team_project', ['project_id'])
export class ProjectTeam {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  project_id: string;

  @ManyToOne(() => Project, (project) => project.team)
  @JoinColumn({ name: 'project_id' })
  project: Project;

  @Column({ type: 'uuid' })
  user_id: string;

  @ManyToOne(() => User)
  @JoinColumn({ name: 'user_id' })
  user: User;

  @Column({ type: 'varchar', length: 100 })
  role: string;

  @Column({ type: 'boolean', default: false })
  is_lead: boolean;

  @CreateDateColumn({ type: 'timestamp' })
  assigned_at: Date;

  @Column({ type: 'uuid' })
  assigned_by: string;
}
