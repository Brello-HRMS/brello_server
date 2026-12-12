import { ForbiddenException } from '@nestjs/common';
import { UserRoleMapService } from './user-role-map.service';

describe('UserRoleMapService', () => {
  it('blocks assigning roles for another organization when caller is not platform admin', async () => {
    const mapRepo = {
      checkExists: jest.fn(),
      create: jest.fn(),
      save: jest.fn(),
    };
    const userRepo = { findOne: jest.fn() };
    const roleRepo = { findOne: jest.fn() };

    const service = new UserRoleMapService(
      mapRepo as any,
      userRepo as any,
      roleRepo as any,
    );

    await expect(
      service.create(
        {
          user_id: 'u-1',
          role_id: 'role-1',
          organization_id: 'org-other',
        } as any,
        {
          userId: 'admin-1',
          organizationId: 'org-1',
          enterpriseId: 'ent-1',
          appId: 'app-1',
          isPlatformAdmin: false,
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
