import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { DeepPartial } from 'typeorm';
import { ProjectRepository } from '../repositories/project.repository';
import { ClientService } from '../../client/services/client.service';
import { CreateProjectDto } from '../dto/create-project.dto';
import { UpdateProjectDto } from '../dto/update-project.dto';
import { ListProjectsDto } from '../dto/list-projects.dto';
import { AssignTeamDto } from '../dto/assign-team.dto';
import { UploadContractDto } from '../dto/upload-contract.dto';
import { Project } from '../entities/project.entity';
import { ListingHelper } from '../../../common/utils/listing.helper';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { PaginatedResponse } from '../../../common/dto/pagination.dto';
import { DocumentService } from '../../document/services/document.service';
import { FolderType } from '../../document/enums/document.enum';
import { SearchIndexingService } from '../../global-search/services/search-indexing.service';
import { ProjectContract } from '../entities/project-contract.entity';
import { AuditContextService } from '../../audit/services/audit-context.service';

@Injectable()
export class ProjectService {
  private readonly logger = new Logger(ProjectService.name);

  constructor(
    private readonly projectRepository: ProjectRepository,
    private readonly clientService: ClientService,
    private readonly documentService: DocumentService,
    private readonly searchIndexingService: SearchIndexingService,
    private readonly auditContext: AuditContextService,
  ) {}

  async create(
    clientId: string,
    dto: CreateProjectDto,
    user: LoggedInUser,
  ): Promise<Project> {
    this.logger.log(`Creating project: ${dto.name} for client: ${clientId}`);

    // 1. Validate Client exists and belongs to same org
    await this.clientService.findOne(clientId, user);

    // 2. Validate Uniqueness (client_id, name)
    const existingProject = await this.projectRepository.findOne({
      where: { client_id: clientId, name: dto.name },
    });
    if (existingProject) {
      throw new ConflictException(
        `Project with name "${dto.name}" already exists for this client`,
      );
    }

    // 3. Validate Dates
    if (
      dto.start_date &&
      dto.end_date &&
      new Date(dto.end_date) < new Date(dto.start_date)
    ) {
      throw new BadRequestException(
        'End date must be greater than or equal to start date',
      );
    }

    const projectData = {
      ...dto,
      client_id: clientId,
      organization_id: user.organizationId,
      enterprise_id: user.enterpriseId,
      created_by: user.userId,
    };

    const project = await this.projectRepository.create(
      projectData as DeepPartial<Project>,
    );
    this.searchIndexingService.indexProject(
      project,
      user.enterpriseId,
      user.organizationId,
    );
    return project;
  }

  async findAllByClient(
    clientId: string,
    query: ListProjectsDto,
    user: LoggedInUser,
  ): Promise<PaginatedResponse<Project>> {
    this.logger.log(`Fetching projects for client: ${clientId}`);

    // Ensure client belongs to org
    await this.clientService.findOne(clientId, user);

    const queryBuilder = this.projectRepository
      .getQueryBuilder('project')
      .where('project.client_id = :clientId', { clientId });

    return ListingHelper.apply(queryBuilder, query, user, {
      searchFields: ['name', 'description'],
      filterFields: ['project_status', 'priority'],
      alias: 'project',
    });
  }

  async findAll(
    query: ListProjectsDto,
    user: LoggedInUser,
  ): Promise<PaginatedResponse<Project>> {
    this.logger.log(
      `Fetching all projects for organization: ${user.organizationId}`,
    );

    const queryBuilder = this.projectRepository
      .getQueryBuilder('project')
      .leftJoinAndSelect('project.client', 'client')
      .leftJoinAndSelect('project.team', 'team')
      .leftJoinAndSelect('team.user', 'teamUser');

    // Default sort by client name if not provided
    if (!query.sort_by) {
      query.sort_by = 'client.name';
      query.sort_order = 'ASC';
    }

    return ListingHelper.apply(queryBuilder, query, user, {
      searchFields: ['name', 'description', 'client.name'],
      filterFields: ['project_status', 'priority', 'client_id'],
      alias: 'project',
    });
  }

  async findMyProjects(
    query: ListProjectsDto,
    user: LoggedInUser,
  ): Promise<Project[]> {
    this.logger.log(`Fetching assigned projects for user: ${user.userId}`);

    const qb = this.projectRepository
      .getQueryBuilder('project')
      .leftJoinAndSelect('project.client', 'client')
      .leftJoinAndSelect('project.team', 'team')
      .leftJoinAndSelect('team.user', 'teamUser')
      .innerJoin('project.team', 'ptmFilter', 'ptmFilter.user_id = :userId', {
        userId: user.userId,
      })
      .where('project.organization_id = :orgId', {
        orgId: user.organizationId,
      });

    const status = query?.status || query?.project_status;
    if (status) {
      qb.andWhere('project.project_status = :status', { status });
    }

    if (query?.search) {
      qb.andWhere(
        '(project.name ILIKE :search OR project.description ILIKE :search)',
        { search: `%${query.search}%` },
      );
    }

    return qb.orderBy('project.name', 'ASC').getMany();
  }

  async findOne(
    id: string,
    user: LoggedInUser,
    requireTeamMembership = false,
  ): Promise<Project> {
    this.logger.log(`Fetching project: ${id}`);

    const project = await this.projectRepository.findById(id);

    if (!project || project.organization_id !== user.organizationId) {
      throw new NotFoundException(`Project with ID "${id}" not found`);
    }

    if (requireTeamMembership) {
      const isMember = project.team?.some((m) => m.user_id === user.userId);
      if (!isMember) {
        throw new ForbiddenException(
          'You can only view projects assigned to you.',
        );
      }
    }

    return project;
  }

  async update(
    id: string,
    dto: UpdateProjectDto,
    user: LoggedInUser,
  ): Promise<Project> {
    this.logger.log(`Updating project: ${id}`);

    const project = await this.findOne(id, user);
    this.auditContext.setPreValue(
      project as unknown as Record<string, unknown>,
    );

    // 1. Validate Uniqueness if name is changing
    if (dto.name && dto.name !== project.name) {
      const existingProject = await this.projectRepository.findOne({
        where: { client_id: project.client_id, name: dto.name },
      });
      if (existingProject) {
        throw new ConflictException(
          `Project with name "${dto.name}" already exists for this client`,
        );
      }
    }

    // 2. Validate Dates
    const startDate = dto.start_date || project.start_date;
    const endDate = dto.end_date || project.end_date;
    if (startDate && endDate && new Date(endDate) < new Date(startDate)) {
      throw new BadRequestException(
        'End date must be greater than or equal to start date',
      );
    }

    const updatedProject = await this.projectRepository.update(id, {
      ...dto,
      modified_by: user.userId,
      modified_at: new Date(),
    } as DeepPartial<Project>);

    if (!updatedProject) {
      throw new NotFoundException(
        `Project with ID "${id}" not found after update`,
      );
    }

    this.searchIndexingService.indexProject(
      updatedProject,
      user.enterpriseId,
      user.organizationId,
    );
    return updatedProject;
  }

  async remove(id: string, user: LoggedInUser): Promise<void> {
    this.logger.log(`Deleting project: ${id}`);

    const project = await this.findOne(id, user);
    this.auditContext.setPreValue(
      project as unknown as Record<string, unknown>,
    );

    await this.projectRepository.softDelete(id);
    this.searchIndexingService.removeProject(id, user.enterpriseId);
  }

  async assignTeam(
    id: string,
    dto: AssignTeamDto,
    user: LoggedInUser,
  ): Promise<void> {
    this.logger.log(`Assigning team to project: ${id}`);

    await this.findOne(id, user);

    const leadCount = dto.members.filter((m) => m.is_lead).length;
    if (leadCount > 1) {
      throw new BadRequestException('A project can have at most one team lead');
    }

    if (
      dto.members.length > 0 &&
      typeof this.projectRepository.areUsersInOrganization === 'function'
    ) {
      const valid = await this.projectRepository.areUsersInOrganization(
        dto.members.map((m) => m.user_id),
        user.organizationId,
      );
      if (!valid) {
        throw new BadRequestException(
          'All assigned team members must belong to your organization',
        );
      }
    }

    // V1: Replace existing team mapping
    await this.projectRepository.replaceTeam(id, dto.members, user.userId);
  }

  async uploadContract(
    id: string,
    dto: UploadContractDto,
    user: LoggedInUser,
  ): Promise<ProjectContract> {
    this.logger.log(`Uploading contract for project: ${id}`);

    await this.findOne(id, user);

    // 1. Get document details from DocumentService
    const document = await this.documentService.findOne(dto.documentId, user);

    // 2. Link to Project Contract
    return this.projectRepository.addContract({
      project_id: id,
      file_name: document.originalName,
      file_url: document.url,
      file_type: document.mimeType,
      uploaded_by: user.userId,
      document_id: dto.documentId,
    });
  }

  async getTeam(id: string, user: LoggedInUser, requireTeamMembership = false) {
    this.logger.log(`Fetching team for project: ${id}`);
    await this.findOne(id, user, requireTeamMembership);
    return this.projectRepository.getTeam(id);
  }

  async getContracts(
    id: string,
    user: LoggedInUser,
    requireTeamMembership = false,
  ) {
    this.logger.log(`Fetching contracts for project: ${id}`);
    await this.findOne(id, user, requireTeamMembership);
    return this.projectRepository.getContracts(id);
  }

  async removeTeamMember(id: string, userId: string, user: LoggedInUser) {
    this.logger.log(`Removing member: ${userId} from project: ${id}`);
    await this.findOne(id, user);
    await this.projectRepository.removeTeamMember(id, userId);
  }

  async removeContract(
    projectId: string,
    contractId: string,
    user: LoggedInUser,
  ) {
    this.logger.log(
      `Removing contract: ${contractId} from project: ${projectId}`,
    );

    // 1. Ensure project belongs to user's org
    await this.findOne(projectId, user);

    // 2. Ensure contract exists and belongs to this project
    const contract = await this.projectRepository.findContractById(contractId);
    if (!contract || contract.project_id !== projectId) {
      throw new NotFoundException(
        `Contract with ID "${contractId}" not found for this project`,
      );
    }

    // 3. Delete from repository
    await this.projectRepository.removeContract(contractId);

    // 4. Delete from document service
    if (contract.document_id) {
      try {
        await this.documentService.remove(contract.document_id, user);
      } catch (error) {
        this.logger.warn(
          `Failed to delete document ${contract.document_id} while removing contract ${contractId}: ${error.message}`,
        );
      }
    }
  }
}
