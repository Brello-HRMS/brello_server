import { ForbiddenException } from '@nestjs/common';
import { ModuleAccessService } from './module-access.service';

describe('ModuleAccessService', () => {
  it('verifies role tenant scope via roleService.findOne on create and findByRole', async () => {
    const roleService = {
      findOne: jest
        .fn()
        .mockRejectedValue(new ForbiddenException('Cross-org denied')),
    };
    const actionRepo = { syncActionsCodeAndName: jest.fn() };
    const service = new ModuleAccessService(
      { create: jest.fn(), save: jest.fn(), findByRole: jest.fn() } as any,
      {} as any,
      actionRepo as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      roleService as any,
      {} as any,
      {} as any,
    );

    const caller = {
      userId: 'u-1',
      organizationId: 'org-1',
      enterpriseId: 'ent-1',
      appId: 'app-1',
      isPlatformAdmin: false,
    };

    await expect(
      service.create({ role_id: 'role-other' } as any, caller),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.findByRole('role-other', caller),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(roleService.findOne).toHaveBeenCalledTimes(2);
  });

  it('rejects assignByCode when module is not enabled in organization active plan', async () => {
    const planModuleRepo = { findByPlanId: jest.fn().mockResolvedValue([]) };
    const service = new ModuleAccessService(
      { findOne: jest.fn(), create: jest.fn(), save: jest.fn() } as any,
      {
        findByCodeAndApp: jest
          .fn()
          .mockResolvedValue({ id: 'mod-1', code: 'PAYROLL' }),
      } as any,
      {
        syncActionsCodeAndName: jest.fn(),
        findByCode: jest.fn().mockResolvedValue({ id: 'act-1', name: 'view' }),
      } as any,
      {
        findByUserId: jest.fn().mockResolvedValue([
          {
            role_id: 'role-1',
            organization_id: 'org-1',
            role: { id: 'role-1', name: 'Admin', app_id: 'app-1' },
          },
        ]),
      } as any,
      {
        findActiveByOrganization: jest
          .fn()
          .mockResolvedValue({ plan_id: 'plan-free' }),
      } as any,
      planModuleRepo as any,
      { findByPlanAndModule: jest.fn() } as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.assignByCode(
        { module_code: 'PAYROLL', action_code: 'view', access_flag: true },
        {
          userId: 'u-1',
          organizationId: 'org-1',
          enterpriseId: 'ent-1',
          appId: 'app-1',
          isPlatformAdmin: false,
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  describe('findAll', () => {
    const caller = {
      userId: 'u-1',
      organizationId: 'org-1',
      enterpriseId: 'ent-1',
      appId: 'app-1',
      isPlatformAdmin: false,
    };
    const build = (repo: any, roleService: any = {}) =>
      new ModuleAccessService(
        repo,
        {} as any,
        { syncActionsCodeAndName: jest.fn() } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        roleService,
        {} as any,
        {} as any,
      );

    it('filters to the caller organisation in the query', async () => {
      const repo = { findAll: jest.fn().mockResolvedValue([]) };
      await build(repo).findAll(caller);
      expect(repo.findAll).toHaveBeenCalledWith({
        organizationId: 'org-1',
        roleId: undefined,
      });
    });

    it('checks the role belongs to the caller before filtering by it', async () => {
      const repo = { findAll: jest.fn().mockResolvedValue([]) };
      const roleService = {
        findOne: jest
          .fn()
          .mockRejectedValue(new ForbiddenException('Cross-org denied')),
      };
      await expect(
        build(repo, roleService).findAll(caller, 'role-other'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(repo.findAll).not.toHaveBeenCalled();
    });

    it('lets platform admins list every organisation', async () => {
      const repo = { findAll: jest.fn().mockResolvedValue([]) };
      await build(repo).findAll({ ...caller, isPlatformAdmin: true }, 'r-1');
      expect(repo.findAll).toHaveBeenCalledWith({ roleId: 'r-1' });
    });
  });

  describe('role permission editor', () => {
    const caller = {
      userId: 'u-1',
      organizationId: 'org-1',
      enterpriseId: 'ent-1',
      appId: 'app-1',
      isPlatformAdmin: false,
    };
    const actions = [
      'view',
      'create',
      'edit',
      'update',
      'delete',
      'clone',
      'approve',
    ].map((n) => ({ id: `a-${n}`, name: n }));
    const modules = [
      { id: 'm-dash', code: 'DASH', name: 'Dashboard', app_id: 'app-1' },
      {
        id: 'm-leave',
        code: 'LEAVE_REQUESTS',
        name: 'Leave Requests',
        app_id: 'app-1',
      },
      { id: 'm-emp', code: 'EMP_LETTERS', name: 'My Letters', app_id: 'app-2' },
    ];
    const build = (existing: any[] = [], roleApps: any[] = []) => {
      const accessRepo = {
        findByRole: jest.fn().mockResolvedValue(existing),
        delete: jest.fn().mockResolvedValue(undefined),
        save: jest.fn().mockResolvedValue(undefined),
        saveMany: jest.fn().mockResolvedValue([]),
        create: jest.fn((x) => x),
      };
      const roleAppRepo = {
        findByRoleId: jest.fn().mockResolvedValue(roleApps),
        syncAppsForRole: jest.fn().mockResolvedValue(undefined),
      };
      const service = new ModuleAccessService(
        accessRepo as any,
        {
          findByAppIds: jest.fn().mockResolvedValue(modules),
          findByIds: jest.fn().mockResolvedValue(modules),
        } as any,
        { findAll: jest.fn().mockResolvedValue(actions) } as any,
        {} as any,
        { findActiveByOrganization: jest.fn().mockResolvedValue(null) } as any,
        {} as any,
        {} as any,
        {
          findOne: jest.fn().mockResolvedValue({
            id: 'r-1',
            name: 'HR',
            code: 'HR',
            app_id: 'app-1',
            organization_id: 'org-1',
          }),
        } as any,
        {} as any,
        roleAppRepo as any,
      );
      return { service, accessRepo, roleAppRepo };
    };

    it('offers basic actions everywhere, special ones only where checked, and one Edit box', async () => {
      const { service } = build([
        { module_id: 'm-dash', action_id: 'a-update', access_flag: true },
      ]);
      const list = await service.getPermissionsList('r-1', caller);
      const dash = list
        .filter((p: any) => p.moduleId === 'm-dash')
        .map((p: any) => p.name);
      expect(dash).toEqual([
        'Dashboard - VIEW',
        'Dashboard - CREATE',
        'Dashboard - EDIT',
        'Dashboard - DELETE',
      ]);
      // Update granted shows as Edit ticked
      expect(list.find((p: any) => p.name === 'Dashboard - EDIT').checked).toBe(
        true,
      );
      // LEAVE_REQUESTS is approved by a server route
      expect(list.map((p: any) => p.name)).toContain(
        'Leave Requests - APPROVE',
      );
      expect(list.map((p: any) => p.name)).not.toContain(
        'Leave Requests - CLONE',
      );
    });

    it('saves Edit to edit and update, keeps hidden grants, and opens the other app', async () => {
      const { service, accessRepo, roleAppRepo } = build([
        {
          id: 'x-clone',
          module_id: 'm-dash',
          action_id: 'a-clone',
          access_flag: true,
        },
      ]);
      await service.updatePermissionsList(
        'r-1',
        {
          permissions: [
            { module_id: 'm-dash', action_id: 'a-edit', checked: true },
            { module_id: 'm-emp', action_id: 'a-view', checked: true },
          ],
        },
        caller,
      );
      const inserted = accessRepo.create.mock.calls.map(
        ([x]: any) => `${x.module_id}:${x.action_id}`,
      );
      expect(inserted).toEqual(
        expect.arrayContaining([
          'm-dash:a-edit',
          'm-dash:a-update',
          'm-emp:a-view',
        ]),
      );
      // "Dashboard – Clone" is no longer shown, so it is left alone
      expect(accessRepo.delete).not.toHaveBeenCalled();
      expect(roleAppRepo.syncAppsForRole).toHaveBeenCalledWith('r-1', [
        'app-1',
        'app-2',
      ]);
    });
  });
});
