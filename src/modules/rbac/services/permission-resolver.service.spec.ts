import { Status } from '../../../common/enums';
import { PermissionResolverService } from './permission-resolver.service';
import { SubscriptionStatus } from '../../plan/entities/organization-subscription.entity';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'u-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-admin',
  isPlatformAdmin: false,
};

describe('PermissionResolverService', () => {
  it('returns empty permissions when user has no active roles in org + app', async () => {
    const userRoleMapRepo: any = {
      createQueryBuilder: jest.fn(() => ({
        innerJoin: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getRawMany: jest.fn().mockResolvedValue([]),
      })),
    };
    const subRepo: any = { findOne: jest.fn().mockResolvedValue(null) };

    const service = new PermissionResolverService(
      userRoleMapRepo,
      {} as any,
      {} as any,
      subRepo,
      {} as any,
      {} as any,
    );

    const res = await service.resolve(user);
    expect(res.modules).toEqual([]);
    expect(res.permissions.size).toBe(0);
  });

  it('intersects role actions with plan limits and propagates child access to parent WBS view', async () => {
    const userRoleMapRepo: any = {
      createQueryBuilder: jest.fn(() => ({
        innerJoin: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getRawMany: jest.fn().mockResolvedValue([{ roleId: 'role-1' }]),
      })),
    };

    const actionQuery = {
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([
        { id: 'act-view', name: 'view' },
        { id: 'act-create', name: 'create' },
      ]),
    };

    const moduleAccessRepo: any = {
      createQueryBuilder: jest.fn(() => ({
        innerJoinAndSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([
          { module_id: 'mod-child', action: { name: 'view' } },
          { module_id: 'mod-child', action: { name: 'delete' } }, // disallowed by plan
        ]),
      })),
      manager: { createQueryBuilder: jest.fn(() => actionQuery) },
    };

    const appModuleRepo: any = {
      find: jest.fn().mockResolvedValue([
        {
          id: 'mod-parent',
          name: 'Payroll',
          code: 'PAYROLL',
          wbs_code: '06',
          parent_id: null,
          app_id: 'app-admin',
          status: Status.ACTIVE,
        },
        {
          id: 'mod-child',
          name: 'Listing',
          code: 'PAYROLL_OVERVIEW',
          wbs_code: '06.1',
          parent_id: 'mod-parent',
          app_id: 'app-admin',
          status: Status.ACTIVE,
        },
      ]),
    };

    const subRepo: any = {
      findOne: jest.fn().mockResolvedValue({
        plan_id: 'plan-std',
        sub_status: SubscriptionStatus.ACTIVE,
        end_date: new Date(Date.now() + 86400_000),
      }),
    };
    const planModuleRepo: any = {
      find: jest.fn().mockResolvedValue([{ module_id: 'mod-child', enabled: true }]),
    };
    const planModuleActionRepo: any = {
      find: jest.fn().mockResolvedValue([
        { module_id: 'mod-child', action_id: 'act-view', enabled: true },
      ]),
    };

    const service = new PermissionResolverService(
      userRoleMapRepo,
      moduleAccessRepo,
      appModuleRepo,
      subRepo,
      planModuleRepo,
      planModuleActionRepo,
    );

    const res = await service.resolve(user);
    const parent = res.modules.find((m) => m.code === 'PAYROLL');
    const child = res.modules.find((m) => m.code === 'PAYROLL_OVERVIEW');

    expect(parent?.actions.has('view')).toBe(true);
    expect(child?.actions.has('view')).toBe(true);
    expect(child?.actions.has('delete')).toBe(false);
    expect(await service.hasPermission(user, 'PAYROLL_OVERVIEW', 'VIEW')).toBe(true);
    expect(await service.hasPermission(user, 'PAYROLL_OVERVIEW', 'delete')).toBe(false);
  });
});
