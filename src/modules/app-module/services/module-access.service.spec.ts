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
});
