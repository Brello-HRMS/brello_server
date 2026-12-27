import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { RoleService } from './role.service';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { Status } from '../../../common/enums';
import { RoleRepository } from '../repositories/role.repository';
import { RoleAppRepository } from '../repositories/role-app.repository';
import { SearchIndexingService } from '../../global-search/services/search-indexing.service';
import { AuditContextService } from '../../audit/services/audit-context.service';
import { CreateRoleDto } from '../dto/create-role.dto';
import { UpdateRoleDto } from '../dto/update-role.dto';
import { ListRolesDto } from '../dto/list-roles.dto';

const regularUser: LoggedInUser = {
  userId: 'user-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

const platformAdmin: LoggedInUser = {
  userId: 'admin-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: true,
};

interface MockQueryBuilder {
  andWhere: jest.Mock;
  orderBy: jest.Mock;
  skip: jest.Mock;
  take: jest.Mock;
  getCount: jest.Mock;
  getMany: jest.Mock;
}

describe('RoleService', () => {
  let roleRepository: {
    findByName: jest.Mock;
    create: jest.Mock;
    getListingQueryBuilder: jest.Mock;
    findByFilter: jest.Mock;
    findById: jest.Mock;
    update: jest.Mock;
    softDelete: jest.Mock;
    findPlatformSystemRoles: jest.Mock;
    findPlatformRoleById: jest.Mock;
  };
  let roleAppRepository: {
    findByRoleId: jest.Mock;
    findByRoleIds: jest.Mock;
    syncAppsForRole: jest.Mock;
    deleteByRoleId: jest.Mock;
    filterEnterpriseApps: jest.Mock;
  };
  let searchIndexingService: {
    indexRole: jest.Mock;
    removeRole: jest.Mock;
  };
  let auditContext: {
    setPreValue: jest.Mock;
  };
  let service: RoleService;

  const makeQueryBuilder = (
    rows: Record<string, unknown>[] = [],
    total = 0,
  ): MockQueryBuilder => {
    const qb: MockQueryBuilder = {
      andWhere: jest.fn(),
      orderBy: jest.fn(),
      skip: jest.fn(),
      take: jest.fn(),
      getCount: jest.fn().mockResolvedValue(total),
      getMany: jest.fn().mockResolvedValue(rows),
    };
    qb.andWhere.mockReturnValue(qb);
    qb.orderBy.mockReturnValue(qb);
    qb.skip.mockReturnValue(qb);
    qb.take.mockReturnValue(qb);
    return qb;
  };

  beforeEach(() => {
    roleRepository = {
      findByName: jest.fn().mockResolvedValue(null),
      create: jest.fn((data: Record<string, unknown>) =>
        Promise.resolve({ id: 'role-1', ...data }),
      ),
      getListingQueryBuilder: jest.fn(() => makeQueryBuilder()),
      findByFilter: jest.fn().mockResolvedValue([]),
      findById: jest.fn(),
      update: jest.fn((id: string, data: Record<string, unknown>) =>
        Promise.resolve({ id, ...data }),
      ),
      softDelete: jest.fn().mockResolvedValue(true),
      findPlatformSystemRoles: jest.fn().mockResolvedValue([]),
      findPlatformRoleById: jest.fn(),
    };
    roleAppRepository = {
      findByRoleId: jest.fn().mockResolvedValue([]),
      findByRoleIds: jest.fn().mockResolvedValue(new Map()),
      syncAppsForRole: jest.fn().mockResolvedValue(undefined),
      deleteByRoleId: jest.fn().mockResolvedValue(undefined),
      filterEnterpriseApps: jest.fn().mockResolvedValue([]),
    };
    searchIndexingService = {
      indexRole: jest.fn(),
      removeRole: jest.fn(),
    };
    auditContext = {
      setPreValue: jest.fn(),
    };

    service = new RoleService(
      roleRepository as unknown as RoleRepository,
      roleAppRepository as unknown as RoleAppRepository,
      searchIndexingService as unknown as SearchIndexingService,
      auditContext as unknown as AuditContextService,
    );
  });

  describe('create', () => {
    it('links every chosen app, and refuses apps outside the subscription', async () => {
      roleAppRepository.filterEnterpriseApps.mockResolvedValue([
        'app-admin',
        'app-emp',
      ]);
      roleRepository.create.mockImplementation((data: any) =>
        Promise.resolve({ id: 'role-new', ...data }),
      );
      await service.create(
        {
          name: 'Staff',
          app_id: 'app-admin',
          app_ids: ['app-admin', 'app-emp'],
        } as CreateRoleDto,
        regularUser,
      );
      expect(roleAppRepository.syncAppsForRole).toHaveBeenCalledWith(
        'role-new',
        ['app-admin', 'app-emp'],
      );

      roleAppRepository.filterEnterpriseApps.mockResolvedValue(['app-admin']);
      await expect(
        service.create(
          {
            name: 'Other',
            app_id: 'app-admin',
            app_ids: ['app-admin', 'app-work'],
          } as CreateRoleDto,
          regularUser,
        ),
      ).rejects.toThrow('not part of your subscription');
    });

    it('creates a role scoped to user enterprise and org and indexes it', async () => {
      const dto = {
        name: 'HR Manager',
        description: 'Manages HR',
      } as CreateRoleDto;

      const result = await service.create(dto, regularUser);

      expect(roleRepository.findByName).toHaveBeenCalledWith(
        'HR Manager',
        'org-1',
        'ent-1',
      );
      expect(roleRepository.create).toHaveBeenCalledWith({
        name: 'HR Manager',
        description: 'Manages HR',
        enterprise_id: 'ent-1',
        organization_id: 'org-1',
        is_system_role: false,
      });
      expect(searchIndexingService.indexRole).toHaveBeenCalledWith(
        result,
        'ent-1',
        'org-1',
      );
      expect(result.id).toBe('role-1');
    });

    it('throws ConflictException when role name already exists', async () => {
      roleRepository.findByName.mockResolvedValueOnce({ id: 'existing-1' });

      await expect(
        service.create({ name: 'HR Manager' } as CreateRoleDto, regularUser),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(roleRepository.create).not.toHaveBeenCalled();
    });

    it('throws ForbiddenException for non-platform admin creating global system role without org context', async () => {
      const userWithoutOrg: LoggedInUser = {
        ...regularUser,
        organizationId: '',
      };

      await expect(
        service.create(
          { name: 'Global Role', is_system_defined: true } as CreateRoleDto,
          userWithoutOrg,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('allows platform admin to create system-defined role', async () => {
      const result = await service.create(
        { name: 'System Role', is_system_defined: true } as CreateRoleDto,
        platformAdmin,
      );

      expect(result.is_system_role).toBe(true);
    });
  });

  describe('findAll', () => {
    it('filters by enterprise, org, non-deleted status, optional filters, and maps sort fields', async () => {
      const roles = [{ id: 'role-1', name: 'Manager' }];
      const qb = makeQueryBuilder(roles, 1);
      roleRepository.getListingQueryBuilder.mockReturnValueOnce(qb);

      const query = {
        app_id: 'app-1',
        is_system_role: false,
        sort: 'createdAt_ASC',
        page: 2,
        limit: 5,
      } as ListRolesDto;

      const res = await service.findAll(regularUser, query);

      expect(qb.andWhere).toHaveBeenCalledWith(
        'role.enterprise_id = :enterpriseId',
        { enterpriseId: 'ent-1' },
      );
      expect(qb.andWhere).toHaveBeenCalledWith(
        'role.organization_id = :organizationId',
        { organizationId: 'org-1' },
      );
      expect(qb.andWhere).toHaveBeenCalledWith('role.app_id = :appId', {
        appId: 'app-1',
      });
      expect(qb.andWhere).toHaveBeenCalledWith(
        'role.is_system_role = :isSystem',
        { isSystem: false },
      );
      expect(qb.andWhere).toHaveBeenCalledWith('role.status != :deleted', {
        deleted: Status.DELETED,
      });
      expect(qb.orderBy).toHaveBeenCalledWith('role.created_at', 'ASC');
      expect(qb.skip).toHaveBeenCalledWith(5);
      expect(qb.take).toHaveBeenCalledWith(5);
      expect(res).toEqual({
        data: roles,
        meta: { total: 1, page: 2, limit: 5, totalPages: 1 },
      });
    });

    it('maps updatedAt and keeps unmapped sort fields as-is', async () => {
      const qb1 = makeQueryBuilder([], 0);
      roleRepository.getListingQueryBuilder.mockReturnValueOnce(qb1);
      await service.findAll(regularUser, {
        sort: 'updatedAt_DESC',
      } as ListRolesDto);
      expect(qb1.orderBy).toHaveBeenCalledWith('role.updated_at', 'DESC');

      const qb2 = makeQueryBuilder([], 0);
      roleRepository.getListingQueryBuilder.mockReturnValueOnce(qb2);
      await service.findAll(regularUser, { sort: 'name_ASC' } as ListRolesDto);
      expect(qb2.orderBy).toHaveBeenCalledWith('role.name', 'ASC');
    });
  });

  describe('findByFilter', () => {
    it('delegates to roleRepository.findByFilter', async () => {
      const roles = [{ id: 'r-1' }];
      roleRepository.findByFilter.mockResolvedValueOnce(roles);

      const res = await service.findByFilter('org-1', 'ent-1', regularUser);

      expect(roleRepository.findByFilter).toHaveBeenCalledWith(
        'org-1',
        'ent-1',
      );
      expect(res).toEqual(roles);
    });

    it('overrides caller-supplied org/enterprise ids with logged-in user tenant ids for non-platform admins', async () => {
      roleRepository.findByFilter.mockResolvedValueOnce([]);

      await service.findByFilter('org-other', 'ent-other', regularUser);

      expect(roleRepository.findByFilter).toHaveBeenCalledWith(
        regularUser.organizationId,
        regularUser.enterpriseId,
      );
    });

    it('defaults to the caller organisation when no ids are passed', async () => {
      await service.findByFilter(undefined, undefined, regularUser);

      expect(roleRepository.findByFilter).toHaveBeenCalledWith(
        regularUser.organizationId,
        regularUser.enterpriseId,
      );
    });

    it('requires both ids from platform admins', async () => {
      await expect(
        service.findByFilter(undefined, 'ent-1', platformAdmin),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(roleRepository.findByFilter).not.toHaveBeenCalled();

      await service.findByFilter('org-9', 'ent-9', platformAdmin);
      expect(roleRepository.findByFilter).toHaveBeenCalledWith(
        'org-9',
        'ent-9',
      );
    });
  });

  describe('findOne', () => {
    it('returns role when within user enterprise and organization', async () => {
      const role = {
        id: 'role-1',
        enterprise_id: 'ent-1',
        organization_id: 'org-1',
      };
      roleRepository.findById.mockResolvedValueOnce(role);

      const res = await service.findOne('role-1', regularUser);
      expect(res).toBe(role);
    });

    it('throws NotFoundException when role does not exist', async () => {
      roleRepository.findById.mockResolvedValueOnce(null);

      await expect(
        service.findOne('missing', regularUser),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws ForbiddenException when non-platform admin accesses another org or enterprise role', async () => {
      roleRepository.findById.mockResolvedValueOnce({
        id: 'role-other-org',
        enterprise_id: 'ent-1',
        organization_id: 'org-2',
      });
      await expect(
        service.findOne('role-other-org', regularUser),
      ).rejects.toBeInstanceOf(ForbiddenException);

      roleRepository.findById.mockResolvedValueOnce({
        id: 'role-other-ent',
        enterprise_id: 'ent-2',
        organization_id: 'org-1',
      });
      await expect(
        service.findOne('role-other-ent', regularUser),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('allows platform admin to access roles from any org or enterprise', async () => {
      const globalRole = {
        id: 'role-global',
        enterprise_id: null,
        organization_id: null,
      };
      roleRepository.findById.mockResolvedValueOnce(globalRole);

      const res = await service.findOne('role-global', platformAdmin);
      expect(res).toBe(globalRole);
    });
  });

  describe('update', () => {
    const existingRole = {
      id: 'role-1',
      name: 'Old Name',
      enterprise_id: 'ent-1',
      organization_id: 'org-1',
      is_system_role: false,
    };

    it('sets audit preValue, updates role, and reindexes', async () => {
      roleRepository.findById.mockResolvedValueOnce(existingRole);
      roleRepository.findByName.mockResolvedValueOnce(existingRole);
      const updated = {
        ...existingRole,
        name: 'Old Name',
        is_system_role: true,
      };
      roleRepository.update.mockResolvedValueOnce(updated);

      const res = await service.update(
        'role-1',
        { name: 'Old Name', is_system_defined: true } as UpdateRoleDto,
        regularUser,
      );

      expect(auditContext.setPreValue).toHaveBeenCalledWith(existingRole);
      expect(roleRepository.update).toHaveBeenCalledWith('role-1', {
        name: 'Old Name',
        is_system_role: true,
      });
      expect(searchIndexingService.indexRole).toHaveBeenCalledWith(
        updated,
        'ent-1',
        'org-1',
      );
      expect(res).toBe(updated);
    });

    it('throws ConflictException when renaming to another existing role name', async () => {
      roleRepository.findById.mockResolvedValueOnce(existingRole);
      roleRepository.findByName.mockResolvedValueOnce({
        id: 'role-2',
        name: 'Dup',
      });

      await expect(
        service.update('role-1', { name: 'Dup' } as UpdateRoleDto, regularUser),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('throws ForbiddenException when non-platform admin updates global system role', async () => {
      const sysRole = {
        id: 'sys-1',
        enterprise_id: 'ent-1',
        organization_id: 'org-2',
        is_system_role: true,
      };
      roleRepository.findById.mockResolvedValueOnce(sysRole);

      await expect(
        service.update(
          'sys-1',
          { description: 'x' } as UpdateRoleDto,
          regularUser,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('throws NotFoundException when repository update returns null', async () => {
      roleRepository.findById.mockResolvedValueOnce(existingRole);
      roleRepository.update.mockResolvedValueOnce(null);

      await expect(
        service.update(
          'role-1',
          { description: 'x' } as UpdateRoleDto,
          regularUser,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('remove', () => {
    it('soft deletes non-system role, sets audit preValue, and removes from search index', async () => {
      const role = {
        id: 'role-1',
        enterprise_id: 'ent-1',
        organization_id: 'org-1',
        is_system_role: false,
      };
      roleRepository.findById.mockResolvedValueOnce(role);

      await service.remove('role-1', regularUser);

      expect(auditContext.setPreValue).toHaveBeenCalledWith(role);
      expect(roleRepository.softDelete).toHaveBeenCalledWith('role-1');
      expect(searchIndexingService.removeRole).toHaveBeenCalledWith(
        'role-1',
        'ent-1',
      );
    });

    it('blocks non-platform admin from deleting a system role even within same org', async () => {
      roleRepository.findById.mockResolvedValueOnce({
        id: 'sys-1',
        enterprise_id: 'ent-1',
        organization_id: 'org-1',
        is_system_role: true,
      });

      await expect(service.remove('sys-1', regularUser)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(roleRepository.softDelete).not.toHaveBeenCalled();
    });

    it('allows platform admin to delete a system role', async () => {
      roleRepository.findById.mockResolvedValueOnce({
        id: 'sys-1',
        enterprise_id: 'ent-1',
        organization_id: 'org-1',
        is_system_role: true,
      });

      await service.remove('sys-1', platformAdmin);

      expect(roleRepository.softDelete).toHaveBeenCalledWith('sys-1');
    });

    it('throws NotFoundException when softDelete returns false', async () => {
      roleRepository.findById.mockResolvedValueOnce({
        id: 'role-1',
        enterprise_id: 'ent-1',
        organization_id: 'org-1',
        is_system_role: false,
      });
      roleRepository.softDelete.mockResolvedValueOnce(false);

      await expect(
        service.remove('role-1', regularUser),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('platform role methods', () => {
    it('findPlatformRoles rejects non-platform admins and loads roleApps for platform admins', async () => {
      await expect(
        service.findPlatformRoles(regularUser),
      ).rejects.toBeInstanceOf(ForbiddenException);

      const sysRoles = [{ id: 'p-1', name: 'Super' }];
      const apps = [{ app_id: 'app-1' }];
      roleRepository.findPlatformSystemRoles.mockResolvedValueOnce(sysRoles);
      roleAppRepository.findByRoleIds.mockResolvedValueOnce(
        new Map([['p-1', apps]]),
      );

      const res = await service.findPlatformRoles(platformAdmin);

      expect(roleAppRepository.findByRoleIds).toHaveBeenCalledWith(['p-1']);
      expect(res[0].roleApps).toEqual(apps);
    });

    it('createPlatformRole rejects non-platform admins and syncs app_ids or fallback app_id', async () => {
      await expect(
        service.createPlatformRole(
          { name: 'X', app_id: 'a-1' } as CreateRoleDto,
          regularUser,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      roleAppRepository.findByRoleId.mockResolvedValueOnce([{ app_id: 'a-2' }]);
      const createdWithFallback = await service.createPlatformRole(
        {
          name: '  Platform Ops  ',
          description: 'Ops',
          code: 'P_OPS',
          app_id: 'a-2',
        } as CreateRoleDto,
        platformAdmin,
      );

      expect(roleRepository.create).toHaveBeenCalledWith({
        name: 'Platform Ops',
        description: 'Ops',
        code: 'P_OPS',
        app_id: 'a-2',
        is_system_role: true,
        is_default: true,
        status: Status.ACTIVE,
      });
      expect(roleAppRepository.syncAppsForRole).toHaveBeenCalledWith('role-1', [
        'a-2',
      ]);
      expect(createdWithFallback.roleApps).toEqual([{ app_id: 'a-2' }]);

      await service.createPlatformRole(
        {
          name: 'Multi App',
          app_id: 'a-1',
          app_ids: ['a-1', 'a-3'],
          is_system_defined: false,
        } as CreateRoleDto,
        platformAdmin,
      );
      expect(roleRepository.create).toHaveBeenLastCalledWith(
        expect.objectContaining({ is_default: false }),
      );
      expect(roleAppRepository.syncAppsForRole).toHaveBeenLastCalledWith(
        'role-1',
        ['a-1', 'a-3'],
      );
    });

    it('updatePlatformRole validates admin, existence, updates fields, and syncs app_ids when provided', async () => {
      await expect(
        service.updatePlatformRole('p-1', {} as UpdateRoleDto, regularUser),
      ).rejects.toBeInstanceOf(ForbiddenException);

      roleRepository.findPlatformRoleById.mockResolvedValueOnce(null);
      await expect(
        service.updatePlatformRole('p-1', {} as UpdateRoleDto, platformAdmin),
      ).rejects.toBeInstanceOf(NotFoundException);

      roleRepository.findPlatformRoleById.mockResolvedValueOnce({ id: 'p-1' });
      roleRepository.update.mockResolvedValueOnce({
        id: 'p-1',
        name: 'Renamed',
      });
      roleAppRepository.findByRoleId.mockResolvedValueOnce([{ app_id: 'a-9' }]);

      const res = await service.updatePlatformRole(
        'p-1',
        {
          name: '  Renamed  ',
          description: 'New desc',
          code: 'NEW_CODE',
          is_system_defined: false,
          app_ids: ['a-9'],
        } as UpdateRoleDto,
        platformAdmin,
      );

      expect(roleRepository.update).toHaveBeenCalledWith('p-1', {
        name: 'Renamed',
        description: 'New desc',
        code: 'NEW_CODE',
        is_default: false,
      });
      expect(roleAppRepository.syncAppsForRole).toHaveBeenCalledWith('p-1', [
        'a-9',
      ]);
      expect(res.roleApps).toEqual([{ app_id: 'a-9' }]);
    });

    it('deletePlatformRole validates admin, existence, and cleans up roleApps before softDelete', async () => {
      await expect(
        service.deletePlatformRole('p-1', regularUser),
      ).rejects.toBeInstanceOf(ForbiddenException);

      roleRepository.findPlatformRoleById.mockResolvedValueOnce(null);
      await expect(
        service.deletePlatformRole('p-1', platformAdmin),
      ).rejects.toBeInstanceOf(NotFoundException);

      roleRepository.findPlatformRoleById.mockResolvedValueOnce({ id: 'p-1' });
      await service.deletePlatformRole('p-1', platformAdmin);

      expect(roleAppRepository.deleteByRoleId).toHaveBeenCalledWith('p-1');
      expect(roleRepository.softDelete).toHaveBeenCalledWith('p-1');
    });
  });
});
