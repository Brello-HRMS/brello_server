import { ForbiddenException, NotFoundException } from '@nestjs/common';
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

  describe('findByUserId', () => {
    const caller = {
      userId: 'admin-1',
      organizationId: 'org-1',
      enterpriseId: 'ent-1',
      appId: 'app-1',
      isPlatformAdmin: false,
    };

    it('404s for a user outside the caller organisation', async () => {
      const mapRepo = { findByUserId: jest.fn() };
      const userRepo = { exists: jest.fn().mockResolvedValue(false) };
      const service = new UserRoleMapService(
        mapRepo as any,
        userRepo as any,
        {} as any,
      );

      await expect(
        service.findByUserId('u-unknown', caller),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(userRepo.exists).toHaveBeenCalledWith({
        where: { id: 'u-unknown', organization_id: 'org-1' },
      });
      expect(mapRepo.findByUserId).not.toHaveBeenCalled();
    });

    it('returns the maps of a known user', async () => {
      const maps = [{ id: 'm-1' }];
      const mapRepo = { findByUserId: jest.fn().mockResolvedValue(maps) };
      const userRepo = { exists: jest.fn().mockResolvedValue(true) };
      const service = new UserRoleMapService(
        mapRepo as any,
        userRepo as any,
        {} as any,
      );

      await expect(service.findByUserId('u-1', caller)).resolves.toBe(maps);
    });
  });
});
