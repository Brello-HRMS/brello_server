import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Repository,
  SelectQueryBuilder,
  FindOneOptions,
  DeepPartial,
  In,
} from 'typeorm';
import { Project } from '../entities/project.entity';
import { ProjectTeam } from '../entities/project-team.entity';
import { ProjectContract } from '../entities/project-contract.entity';
import { Status } from 'src/common/enums';
import { User } from '../../user/entities/user.entity';

@Injectable()
export class ProjectRepository {
  constructor(
    @InjectRepository(Project)
    private readonly repository: Repository<Project>,
    @InjectRepository(ProjectTeam)
    private readonly teamRepository: Repository<ProjectTeam>,
    @InjectRepository(ProjectContract)
    private readonly contractRepository: Repository<ProjectContract>,
  ) {}

  getQueryBuilder(alias: string = 'project'): SelectQueryBuilder<Project> {
    return this.repository.createQueryBuilder(alias);
  }

  async create(data: DeepPartial<Project>): Promise<Project> {
    const project = this.repository.create(data);
    return this.repository.save(project);
  }

  async findById(id: string): Promise<Project | null> {
    return this.repository.findOne({
      where: { id },
      relations: ['client', 'contracts', 'team', 'team.user'],
    });
  }

  async findOne(options: FindOneOptions<Project>): Promise<Project | null> {
    return this.repository.findOne(options);
  }

  async update(
    id: string,
    data: DeepPartial<Project>,
  ): Promise<Project | null> {
    await this.repository.save({ id, ...data });
    return this.findById(id);
  }

  async softDelete(id: string): Promise<void> {
    await this.repository.delete(id);
  }

  // Team Management
  async replaceTeam(
    projectId: string,
    members: { user_id: string; role: string; is_lead?: boolean }[],
    assignedBy: string,
  ): Promise<void> {
    // Delete existing team mappings
    await this.teamRepository.delete({ project_id: projectId });

    // Insert new mappings
    if (members.length > 0) {
      const mappings = members.map((member) =>
        this.teamRepository.create({
          project_id: projectId,
          user_id: member.user_id,
          role: member.role,
          is_lead: member.is_lead ?? false,
          assigned_by: assignedBy,
        }),
      );
      await this.teamRepository.save(mappings);
    }
  }

  // Contract Management
  async addContract(data: Partial<ProjectContract>): Promise<ProjectContract> {
    const contract = this.contractRepository.create(data);
    return this.contractRepository.save(contract);
  }

  async getTeam(projectId: string): Promise<ProjectTeam[]> {
    return this.teamRepository.find({
      where: { project_id: projectId },
      relations: ['user'],
      order: { assigned_at: 'DESC' },
    });
  }

  async getContracts(projectId: string): Promise<ProjectContract[]> {
    return this.contractRepository.find({
      where: { project_id: projectId },
      order: { uploaded_at: 'DESC' },
    });
  }

  async findContractById(id: string): Promise<ProjectContract | null> {
    return this.contractRepository.findOne({ where: { id } });
  }

  async removeContract(id: string): Promise<void> {
    await this.contractRepository.delete(id);
  }

  async removeTeamMember(projectId: string, userId: string): Promise<void> {
    await this.teamRepository.delete({
      project_id: projectId,
      user_id: userId,
    });
  }

  async areUsersInOrganization(
    userIds: string[],
    organizationId: string,
  ): Promise<boolean> {
    const uniqueIds = Array.from(new Set(userIds));
    if (uniqueIds.length === 0) return true;
    const count = await this.repository.manager.getRepository(User).count({
      where: {
        id: In(uniqueIds),
        organization_id: organizationId,
        status: Status.ACTIVE,
      },
    });
    return count === uniqueIds.length;
  }
}
