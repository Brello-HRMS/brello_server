import {
  Injectable,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  Logger,
  BadRequestException,
} from '@nestjs/common';
import { CreateRoleDto } from '../dto/create-role.dto';
import { UpdateRoleDto } from '../dto/update-role.dto';
import { RoleRepository } from '../repositories/role.repository';
import { RoleAppRepository } from '../repositories/role-app.repository';
import { Role } from '../entities/role.entity';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { ListRolesDto } from '../dto/list-roles.dto';
import { ListingHelper } from '../../../common/utils/listing.helper';
import { PaginatedResponse } from '../../../common/dto/pagination.dto';
import { Status } from '../../../common/enums';
import { SearchIndexingService } from '../../global-search/services/search-indexing.service';
import { AuditContextService } from '../../audit/services/audit-context.service';

@Injectable()
export class RoleService {
  private readonly logger = new Logger(RoleService.name);

  constructor(
    private readonly roleRepository: RoleRepository,
    private readonly roleAppRepository: RoleAppRepository,
    private readonly searchIndexingService: SearchIndexingService,
    private readonly auditContext: AuditContextService,
  ) {}

  async create(
    createRoleDto: CreateRoleDto,
    user: LoggedInUser,
  ): Promise<Role> {
    this.logger.log(`Creating role: ${createRoleDto.name}`);

    // Automatically attach user's context IDs
    createRoleDto.enterprise_id = user.enterpriseId;
    createRoleDto.organization_id = user.organizationId;

    this.validateSystemRoleAccess(
      user,
      createRoleDto.is_system_defined,
      user.organizationId,
    );

    const existingRole = await this.roleRepository.findByName(
      createRoleDto.name,
      user.organizationId,
      user.enterpriseId,
    );
    if (existingRole) {
      throw new ConflictException(
        `Role with name '${createRoleDto.name}' already exists`,
      );
    }

    const { is_system_defined, app_ids, ...roleData } = createRoleDto;
    await this.assertEnterpriseApps(user, app_ids);
    const role = await this.roleRepository.create({
      ...roleData,
      is_system_role: is_system_defined || false,
    });
    // Without role_apps a role only reaches its primary app, so a role meant
    // for both the Admin and Employee apps never showed the Employee app.
    await this.roleAppRepository.syncAppsForRole(
      role.id,
      [...new Set([role.app_id, ...(app_ids ?? [])])].filter(Boolean),
    );
    this.logger.log(`Role created successfully: ${role.id}`);
    this.searchIndexingService.indexRole(
      role,
      user.enterpriseId,
      user.organizationId,
    );

    return role;
  }

  async findAll(
    user: LoggedInUser,
    query: ListRolesDto,
  ): Promise<PaginatedResponse<Role>> {
    this.logger.log('Fetching all active roles');

    const qb = this.roleRepository.getListingQueryBuilder('role');

    // Filter by user context
    qb.andWhere('role.enterprise_id = :enterpriseId', {
      enterpriseId: user.enterpriseId,
    });
    qb.andWhere('role.organization_id = :organizationId', {
      organizationId: user.organizationId,
    });

    if (query.app_id) {
      qb.andWhere('role.app_id = :appId', { appId: query.app_id });
    }

    if (query.is_system_role !== undefined) {
      qb.andWhere('role.is_system_role = :isSystem', {
        isSystem: query.is_system_role,
      });
    }

    qb.andWhere('role.status != :deleted', { deleted: Status.DELETED });

    // Handle sort parameter from frontend (e.g., createdAt_DESC)
    if (query.sort) {
      const [sortBy, sortOrder] = query.sort.split('_');

      // Map frontend camelCase to backend snake_case
      const fieldMapping: Record<string, string> = {
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      };

      query.sort_by = fieldMapping[sortBy] || sortBy;
      query.sort_order = sortOrder as 'ASC' | 'DESC';
    }

    return ListingHelper.apply(qb, query, user, {
      searchFields: ['name', 'context'],
      filterFields: ['is_system_role', 'app_id'],
      alias: 'role',
    });
  }

  /**
   * Roles of one organisation. Other users always get their own
   * organisation's roles; platform admins must name the organisation.
   */
  async findByFilter(
    organizationId: string | undefined,
    enterpriseId: string | undefined,
    user: LoggedInUser,
  ): Promise<Role[]> {
    if (user.isPlatformAdmin && (!organizationId || !enterpriseId)) {
      throw new BadRequestException(
        'organization_id and enterprise_id are required for platform administrators',
      );
    }
    const targetOrg = user.isPlatformAdmin
      ? organizationId!
      : user.organizationId;
    const targetEnt = user.isPlatformAdmin ? enterpriseId! : user.enterpriseId;
    this.logger.log(
      `Fetching roles for org: ${targetOrg}, enterprise: ${targetEnt}`,
    );
    return this.roleRepository.findByFilter(targetOrg, targetEnt);
  }

  async findOne(id: string, user: LoggedInUser): Promise<Role> {
    this.logger.log(`Fetching role: ${id}`);

    const role = await this.roleRepository.findById(id);
    if (!role) {
      throw new NotFoundException(`Role with ID '${id}' not found`);
    }

    // Platform admins can access any role (including platform system roles with no org)
    if (user.isPlatformAdmin) {
      return role;
    }

    // Security check: ensure user only accesses roles within their context
    if (
      role.enterprise_id !== user.enterpriseId ||
      role.organization_id !== user.organizationId
    ) {
      throw new ForbiddenException(
        'You do not have permission to access this role',
      );
    }

    return role;
  }

  async update(
    id: string,
    updateRoleDto: UpdateRoleDto,
    user: LoggedInUser,
  ): Promise<Role> {
    this.logger.log(`Updating role: ${id}`);

    const existingRole = await this.findOne(id, user);
    this.auditContext.setPreValue(
      existingRole as unknown as Record<string, unknown>,
    );

    if (existingRole.is_system_role) {
      this.validateSystemRoleAccess(user, true, existingRole.organization_id);
    }

    this.validateSystemRoleAccess(
      user,
      updateRoleDto.is_system_defined,
      existingRole.organization_id,
    );

    if (updateRoleDto.name) {
      const duplicateRole = await this.roleRepository.findByName(
        updateRoleDto.name,
        existingRole.organization_id,
        existingRole.enterprise_id,
      );
      if (duplicateRole && duplicateRole.id !== id) {
        throw new ConflictException(
          `Role with name '${updateRoleDto.name}' already exists`,
        );
      }
    }

    const {
      is_system_defined,
      enterprise_id: _ignoredEnt,
      organization_id: _ignoredOrg,
      app_ids,
      ...roleData
    } = updateRoleDto;
    await this.assertEnterpriseApps(user, app_ids);
    const updatedRole = await this.roleRepository.update(id, {
      ...roleData,
      ...(is_system_defined !== undefined
        ? { is_system_role: is_system_defined }
        : {}),
    });
    if (!updatedRole) {
      throw new NotFoundException(
        `Role with ID '${id}' not found after update`,
      );
    }

    if (app_ids?.length || roleData.app_id) {
      await this.roleAppRepository.syncAppsForRole(
        id,
        [
          ...new Set([
            updatedRole.app_id,
            ...(app_ids ??
              (await this.roleAppRepository.findByRoleId(id)).map(
                (ra) => ra.app_id,
              )),
          ]),
        ].filter(Boolean),
      );
    }

    this.logger.log(`Role updated successfully: ${id}`);
    this.searchIndexingService.indexRole(
      updatedRole,
      user.enterpriseId,
      user.organizationId,
    );
    return updatedRole;
  }

  async remove(id: string, user: LoggedInUser): Promise<void> {
    this.logger.log(`Soft deleting role: ${id}`);

    const role = await this.findOne(id, user);
    this.auditContext.setPreValue(role as unknown as Record<string, unknown>);

    if (role.is_system_role) {
      this.validateSystemRoleAccess(user, true);
    }

    const deleted = await this.roleRepository.softDelete(id);
    if (!deleted) {
      throw new NotFoundException(`Failed to delete role with ID '${id}'`);
    }

    this.searchIndexingService.removeRole(id, user.enterpriseId);
    this.logger.log(`Role soft deleted successfully: ${id}`);
  }

  /** Org admins may only attach apps their enterprise subscribes to. */
  private async assertEnterpriseApps(
    user: LoggedInUser,
    appIds?: string[],
  ): Promise<void> {
    if (!appIds?.length || user.isPlatformAdmin || !user.enterpriseId) return;
    const allowed = new Set(
      await this.roleAppRepository.filterEnterpriseApps(
        user.enterpriseId,
        appIds,
      ),
    );
    const unknown = appIds.filter((id) => !allowed.has(id));
    if (unknown.length) {
      throw new BadRequestException(
        'One or more selected apps are not part of your subscription.',
      );
    }
  }

  async findPlatformRoles(user: LoggedInUser): Promise<Role[]> {
    if (!user.isPlatformAdmin) {
      throw new ForbiddenException(
        'Only platform administrators can view platform roles',
      );
    }
    const roles = await this.roleRepository.findPlatformSystemRoles();
    const roleApps = await this.roleAppRepository.findByRoleIds(
      roles.map((r) => r.id),
    );
    for (const role of roles) {
      role.roleApps = roleApps.get(role.id) ?? [];
    }
    return roles;
  }

  async createPlatformRole(
    createRoleDto: CreateRoleDto,
    user: LoggedInUser,
  ): Promise<Role> {
    if (!user.isPlatformAdmin) {
      throw new ForbiddenException(
        'Only platform administrators can manage platform roles',
      );
    }
    const role = await this.roleRepository.create({
      name: createRoleDto.name.trim(),
      description: createRoleDto.description,
      code: createRoleDto.code,
      app_id: createRoleDto.app_id,
      is_system_role: true,
      is_default: createRoleDto.is_system_defined ?? true,
      status: Status.ACTIVE,
    });

    // Sync app associations — use app_ids if provided, otherwise fall back to app_id
    const appIds = createRoleDto.app_ids?.length
      ? createRoleDto.app_ids
      : [createRoleDto.app_id];
    await this.roleAppRepository.syncAppsForRole(role.id, appIds);
    role.roleApps = await this.roleAppRepository.findByRoleId(role.id);

    this.logger.log(`Platform role created: ${role.id}`);
    return role;
  }

  async updatePlatformRole(
    id: string,
    dto: UpdateRoleDto,
    user: LoggedInUser,
  ): Promise<Role> {
    if (!user.isPlatformAdmin) {
      throw new ForbiddenException(
        'Only platform administrators can manage platform roles',
      );
    }
    const role = await this.roleRepository.findPlatformRoleById(id);
    if (!role)
      throw new NotFoundException(`Platform role with ID '${id}' not found`);

    const updated = await this.roleRepository.update(id, {
      ...(dto.name && { name: dto.name.trim() }),
      ...(dto.description !== undefined && { description: dto.description }),
      ...(dto.code !== undefined && { code: dto.code }),
      ...(dto.is_system_defined !== undefined && {
        is_default: dto.is_system_defined,
      }),
    });

    if (dto.app_ids?.length) {
      await this.roleAppRepository.syncAppsForRole(id, dto.app_ids);
    }

    updated!.roleApps = await this.roleAppRepository.findByRoleId(id);
    this.logger.log(`Platform role updated: ${id}`);
    return updated!;
  }

  async deletePlatformRole(id: string, user: LoggedInUser): Promise<void> {
    if (!user.isPlatformAdmin) {
      throw new ForbiddenException(
        'Only platform administrators can manage platform roles',
      );
    }
    const role = await this.roleRepository.findPlatformRoleById(id);
    if (!role)
      throw new NotFoundException(`Platform role with ID '${id}' not found`);
    await this.roleAppRepository.deleteByRoleId(id);
    await this.roleRepository.softDelete(id);
    this.logger.log(`Platform role deleted: ${id}`);
  }

  private validateSystemRoleAccess(
    user: LoggedInUser,
    isSystemRole?: boolean,
    roleOrganizationId?: string,
  ): void {
    // Only block if it's a system role and user is not a platform admin
    if (isSystemRole && !user.isPlatformAdmin) {
      // However, if the role belongs to the user's own organization, allow it
      // This handles cases where roles were mistakenly created as system roles
      if (roleOrganizationId && roleOrganizationId === user.organizationId) {
        return;
      }

      throw new ForbiddenException(
        'Only platform administrators can manage global system-defined roles',
      );
    }
  }
}
