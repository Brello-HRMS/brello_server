import { Status } from '../../../common/enums';
import {
  PermissionResolverService,
  invalidatePermissionCache,
} from './permission-resolver.service';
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
  afterEach(() => invalidatePermissionCache());

  it('returns empty permissions when user has no active roles in org + app', async () => {
    const userRoleMapRepo: any = {
      createQueryBuilder: jest.fn(() => ({
        innerJoin: jest.fn().mockReturnThis(),
        leftJoin: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        distinct: jest.fn().mockReturnThis(),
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
        leftJoin: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        distinct: jest.fn().mockReturnThis(),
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
      find: jest
        .fn()
        .mockResolvedValue([{ module_id: 'mod-child', enabled: true }]),
    };
    const planModuleActionRepo: any = {
      find: jest
        .fn()
        .mockResolvedValue([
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
    expect(await service.hasPermission(user, 'PAYROLL_OVERVIEW', 'VIEW')).toBe(
      true,
    );
    expect(
      await service.hasPermission(user, 'PAYROLL_OVERVIEW', 'delete'),
    ).toBe(false);
  });

  it('grants OWNER role full access to active plan modules/actions across apps and restricts out-of-plan modules', async () => {
    const qb: any = {
      innerJoin: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      distinct: jest.fn().mockReturnThis(),
      getRawMany: jest
        .fn()
        .mockResolvedValue([
          { roleId: 'role-owner', roleName: 'OWNER', roleCode: 'OWNER' },
        ]),
    };
    const userRoleMapRepo: any = { createQueryBuilder: jest.fn(() => qb) };

    const allActionsQuery = {
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getRawMany: jest
        .fn()
        .mockResolvedValue([
          { name: 'View' },
          { name: 'Create' },
          { name: 'Approve' },
        ]),
    };
    const planActionNamesQuery = {
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([
        { id: 'act-view', name: 'View' },
        { id: 'act-create', name: 'Create' },
      ]),
    };

    let qbCall = 0;
    const moduleAccessRepo: any = {
      manager: {
        createQueryBuilder: jest.fn(() =>
          ++qbCall === 1 ? allActionsQuery : planActionNamesQuery,
        ),
      },
    };

    const appModuleRepo: any = {
      find: jest.fn().mockResolvedValue([
        {
          id: 'mod-dash',
          name: 'Dashboard',
          code: 'DASHBOARD',
          wbs_code: '01',
          parent_id: null,
          app_id: 'app-admin',
          status: Status.ACTIVE,
        },
        {
          id: 'mod-proj',
          name: 'Project',
          code: 'PROJECT',
          wbs_code: '08',
          parent_id: null,
          app_id: 'app-admin',
          status: Status.ACTIVE,
        },
      ]),
    };

    const subRepo: any = {
      findOne: jest.fn().mockResolvedValue({
        plan_id: 'plan-free',
        sub_status: SubscriptionStatus.TRIAL,
        end_date: new Date(Date.now() + 86400_000),
      }),
    };
    const planModuleRepo: any = {
      find: jest
        .fn()
        .mockResolvedValue([{ module_id: 'mod-dash', enabled: true }]),
    };
    const planModuleActionRepo: any = {
      find: jest.fn().mockResolvedValue([
        { module_id: 'mod-dash', action_id: 'act-view', enabled: true },
        { module_id: 'mod-dash', action_id: 'act-create', enabled: true },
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
    expect(qb.leftJoin).toHaveBeenCalledWith('role.roleApps', 'roleApp');
    expect(qb.andWhere).toHaveBeenCalledWith(
      '(role.app_id = :appId OR roleApp.app_id = :appId)',
      { appId: 'app-admin' },
    );
    expect(res.planId).toBe('plan-free');
    expect(res.modules.map((m) => m.code)).toEqual(['DASHBOARD']);
    expect([...res.modules[0].actions]).toEqual(['View', 'Create']);
  });

  describe('caching', () => {
    function build() {
      const getRawMany = jest.fn().mockResolvedValue([]);
      const userRoleMapRepo: any = {
        createQueryBuilder: jest.fn(() => ({
          innerJoin: jest.fn().mockReturnThis(),
          leftJoin: jest.fn().mockReturnThis(),
          select: jest.fn().mockReturnThis(),
          addSelect: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          distinct: jest.fn().mockReturnThis(),
          getRawMany,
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
      return { service, getRawMany, subRepo };
    }

    it('shares one resolution across concurrent and repeated checks', async () => {
      const { service, getRawMany } = build();
      await Promise.all([
        service.hasPermission(user, 'A', 'view'),
        service.hasPermission(user, 'A', 'edit'),
        service.resolve(user),
      ]);
      await service.hasPermission(user, 'B', 'view');
      expect(getRawMany).toHaveBeenCalledTimes(1);
    });

    it('keys the cache by user, organization and app', async () => {
      const { service, getRawMany } = build();
      await service.resolve(user);
      await service.resolve({ ...user, appId: 'app-employee' });
      await service.resolve({ ...user, organizationId: 'org-2' });
      expect(getRawMany).toHaveBeenCalledTimes(3);
    });

    it('resolves again after invalidation', async () => {
      const { service, getRawMany } = build();
      await service.resolve(user);
      invalidatePermissionCache('org-1');
      await service.resolve(user);
      expect(getRawMany).toHaveBeenCalledTimes(2);
    });

    it('does not keep a failed resolution', async () => {
      const { service, subRepo } = build();
      subRepo.findOne.mockRejectedValueOnce(new Error('db down'));
      await expect(service.resolve(user)).rejects.toThrow('db down');
      await expect(service.resolve(user)).resolves.toBeDefined();
    });
  });
});
