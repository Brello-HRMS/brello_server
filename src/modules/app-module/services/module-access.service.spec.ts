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
});
