import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { OrganizationService } from './organization.service';
import { Enterprise } from '../../enterprise/entities/enterprise.entity';
import { EnterpriseApp } from '../../enterprise/entities/enterprise-app.entity';
import { Organization } from '../entities/organization.entity';
import { OrganizationProfile } from '../entities/organization-profile.entity';
import { PlanApp } from '../../plan/entities/plan-app.entity';
import { PlanModule } from '../../plan/entities/plan-module.entity';
import { PlanModuleAction } from '../../plan/entities/plan-module-action.entity';
import { App } from '../../app/entities/app.entity';
import { AppModule } from '../../app-module/entities/app-module.entity';
import { Action } from '../../app-module/entities/action.entity';
import { Role } from '../../role/entities/role.entity';
import { RoleApp } from '../../role/entities/role-app.entity';
import { ModuleAccess } from '../../app-module/entities/module-access.entity';
import { UserRoleMap } from '../../rbac/entities/user-role-map.entity';
import { OrganizationSubscription } from '../../plan/entities/organization-subscription.entity';
import { Department } from '../../departments/entities/department.entity';
import { Designation } from '../../designations/entities/designation.entity';
import { BillingCycle } from '../../plan/entities/plan.entity';
import { Status } from '../../../common/enums';

jest.mock('../../letter-management/shared/seed/starter-letter-content', () => ({
  seedStarterLetterContent: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../attendance/seed/default-attendance-policy', () => ({
  seedDefaultAttendancePolicy: jest.fn().mockResolvedValue({ seeded: true }),
}));

describe('OrganizationService', () => {
  let orgRepo: any;
  let enterpriseService: any;
  let dataSource: any;
  let userRepo: any;
  let planService: any;
  let authService: any;
  let auditContext: any;
  let service: OrganizationService;

  beforeEach(() => {
    orgRepo = {
      findBySubdomain: jest.fn().mockResolvedValue([]),
      findByName: jest.fn().mockResolvedValue(null),
    };
    enterpriseService = {};
    dataSource = { createQueryRunner: jest.fn() };
    userRepo = { findById: jest.fn() };
    planService = { findOne: jest.fn().mockResolvedValue({ id: 'plan-1' }) };
    authService = { buildAuthResponse: jest.fn() };
    auditContext = { setPreValue: jest.fn() };

    service = new OrganizationService(
      orgRepo,
      enterpriseService,
      dataSource,
      userRepo,
      planService,
      authService,
      auditContext,
    );
  });

  it('validates user presence, prior org setup, plan assignment, subdomain, and org name uniqueness in setupCompany', async () => {
    userRepo.findById.mockResolvedValueOnce(null);
    await expect(
      service.setupCompany({
        user_id: 'missing',
        name: 'Acme',
        subdomain: 'acme',
      } as any),
    ).rejects.toBeInstanceOf(NotFoundException);

    userRepo.findById.mockResolvedValueOnce({
      id: 'u-1',
      organization_id: 'org-1',
    });
    await expect(
      service.setupCompany({
        user_id: 'u-1',
        name: 'Acme',
        subdomain: 'acme',
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);

    userRepo.findById.mockResolvedValueOnce({
      id: 'u-1',
      organization_id: null,
      plan_id: null,
    });
    await expect(
      service.setupCompany({
        user_id: 'u-1',
        name: 'Acme',
        subdomain: 'acme',
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);

    userRepo.findById.mockResolvedValueOnce({
      id: 'u-1',
      organization_id: null,
      plan_id: 'p-1',
    });
    orgRepo.findBySubdomain.mockResolvedValueOnce([{ id: 'existing-sub' }]);
    await expect(
      service.setupCompany({
        user_id: 'u-1',
        name: 'Acme',
        subdomain: 'acme',
      } as any),
    ).rejects.toThrow(/Subdomain is already taken/);

    userRepo.findById.mockResolvedValueOnce({
      id: 'u-1',
      organization_id: null,
      plan_id: 'p-1',
    });
    orgRepo.findByName.mockResolvedValueOnce({ id: 'existing-name' });
    await expect(
      service.setupCompany({
        user_id: 'u-1',
        name: 'Acme',
        subdomain: 'acme-new',
      } as any),
    ).rejects.toThrow(/Organization name is already taken/);
  });

  it('provisions OWNER role attached only to creator with permissions matching chosen plan and all plan apps', async () => {
    const creator = {
      id: 'u-owner',
      email: 'owner@acme.com',
      phone: '+919999999999',
      organization_id: null,
      enterprise_id: null,
      plan_id: 'plan-std',
    };
    userRepo.findById.mockResolvedValueOnce(creator);
    planService.findOne.mockResolvedValueOnce({
      id: 'plan-std',
      name: 'Standard',
      billing_cycle_default: BillingCycle.MONTHLY,
    });

    const savedRoles: any[] = [];
    const savedRoleApps: any[] = [];
    const savedModuleAccess: any[] = [];
    const savedUserRoleMaps: any[] = [];
    const savedSubs: any[] = [];
    let roleSeq = 1;

    const manager: any = {
      create: jest.fn((entity, data) => ({ __entity: entity, ...data })),
      find: jest.fn(async (entity) => {
        if (entity === PlanApp) {
          return [
            { plan_id: 'plan-std', app_id: 'app-admin', is_active: true },
            { plan_id: 'plan-std', app_id: 'app-emp', is_active: true },
          ];
        }
        if (entity === App) {
          return [
            {
              id: 'app-admin',
              name: 'ADMIN',
              priority: 1,
              status: Status.ACTIVE,
            },
            {
              id: 'app-emp',
              name: 'EMPLOYEE',
              priority: 2,
              status: Status.ACTIVE,
            },
          ];
        }
        if (entity === EnterpriseApp) return [];
        if (entity === Role) {
          return [
            {
              id: 'tpl-emp',
              name: 'EMPLOYEE',
              code: 'EMPLOYEE',
              app_id: 'app-emp',
              is_system_role: true,
              is_default: true,
            },
            {
              id: 'tpl-super',
              name: 'SUPER_ADMIN',
              code: 'SUPER_ADMIN',
              app_id: 'app-admin',
              is_system_role: true,
              is_default: true,
            },
          ];
        }
        if (entity === AppModule) {
          return [
            { id: 'mod-dash', code: 'DASHBOARD', app_id: 'app-admin' },
            { id: 'mod-payroll', code: 'PAYROLL', app_id: 'app-admin' },
            { id: 'mod-proj', code: 'PROJECT', app_id: 'app-admin' }, // Premium-only, disabled in plan_module
            { id: 'mod-emp', code: 'EMP_DASHBOARD', app_id: 'app-emp' },
          ];
        }
        if (entity === Action) {
          return [
            { id: 'act-view', name: 'View' },
            { id: 'act-delete', name: 'Delete' },
          ];
        }
        if (entity === PlanModule) {
          return [
            { plan_id: 'plan-std', module_id: 'mod-dash', enabled: true },
            { plan_id: 'plan-std', module_id: 'mod-payroll', enabled: true },
            { plan_id: 'plan-std', module_id: 'mod-proj', enabled: false },
            { plan_id: 'plan-std', module_id: 'mod-emp', enabled: true },
          ];
        }
        if (entity === PlanModuleAction) {
          return [
            {
              plan_id: 'plan-std',
              module_id: 'mod-dash',
              action_id: 'act-view',
              enabled: true,
            },
            {
              plan_id: 'plan-std',
              module_id: 'mod-dash',
              action_id: 'act-delete',
              enabled: true,
            },
            {
              plan_id: 'plan-std',
              module_id: 'mod-payroll',
              action_id: 'act-view',
              enabled: true,
            },
            {
              plan_id: 'plan-std',
              module_id: 'mod-payroll',
              action_id: 'act-delete',
              enabled: false,
            },
            {
              plan_id: 'plan-std',
              module_id: 'mod-emp',
              action_id: 'act-view',
              enabled: true,
            },
          ];
        }
        if (entity === ModuleAccess)
          return [
            { module_id: 'mod-emp', action_id: 'act-view', access_flag: true },
          ];
        if (entity === RoleApp) return [];
        if (entity === Department || entity === Designation) return [];
        return [];
      }),
      save: jest.fn(async (entityOrObj, maybeArray) => {
        if (entityOrObj === ModuleAccess && Array.isArray(maybeArray)) {
          savedModuleAccess.push(...maybeArray);
          return maybeArray;
        }
        const obj = entityOrObj;
        const entity = obj.__entity;
        if (entity === Enterprise) return { ...obj, id: 'ent-new' };
        if (entity === Organization) return { ...obj, id: 'org-new' };
        if (entity === OrganizationProfile) return { ...obj, id: 'prof-new' };
        if (entity === Role) {
          const saved = { ...obj, id: `role-${roleSeq++}` };
          savedRoles.push(saved);
          return saved;
        }
        if (entity === RoleApp) {
          savedRoleApps.push(obj);
          return obj;
        }
        if (entity === UserRoleMap) {
          savedUserRoleMaps.push(obj);
          return obj;
        }
        if (entity === OrganizationSubscription) {
          savedSubs.push(obj);
          return obj;
        }
        return obj;
      }),
    };

    const queryRunner = {
      connect: jest.fn().mockResolvedValue(undefined),
      startTransaction: jest.fn().mockResolvedValue(undefined),
      commitTransaction: jest.fn().mockResolvedValue(undefined),
      rollbackTransaction: jest.fn().mockResolvedValue(undefined),
      release: jest.fn().mockResolvedValue(undefined),
      manager,
    };
    dataSource.createQueryRunner.mockReturnValue(queryRunner);
    authService.buildAuthResponse.mockResolvedValue({ access_token: 'tok' });

    await service.setupCompany({
      user_id: 'u-owner',
      name: 'Acme',
      subdomain: 'acme',
      business_type_id: 'ind-1',
    });

    const ownerRole = savedRoles.find((r) => r.name === 'OWNER');
    expect(ownerRole).toBeDefined();
    expect(ownerRole).toMatchObject({
      name: 'OWNER',
      code: 'OWNER',
      app_id: 'app-admin',
      enterprise_id: 'ent-new',
      organization_id: 'org-new',
      is_system_role: true,
    });

    // Cloned EMPLOYEE default role (with enterprise_id set), NOT SUPER_ADMIN
    const empRole = savedRoles.find((r) => r.name === 'EMPLOYEE');
    expect(empRole).toMatchObject({
      enterprise_id: 'ent-new',
      organization_id: 'org-new',
      is_system_role: false,
    });
    expect(savedRoles.find((r) => r.name === 'SUPER_ADMIN')).toBeUndefined();

    // Creator ONLY receives OWNER role
    expect(savedUserRoleMaps).toEqual([
      expect.objectContaining({
        user_id: 'u-owner',
        role_id: ownerRole.id,
        organization_id: 'org-new',
      }),
    ]);

    // OWNER covers all apps in the chosen plan
    expect(
      savedRoleApps
        .filter((ra) => ra.role_id === ownerRole.id)
        .map((ra) => ra.app_id),
    ).toEqual(['app-admin', 'app-emp']);

    // OWNER receives full access to plan-enabled modules & actions, excluding disabled modules/actions
    const ownerAccessKeys = savedModuleAccess
      .filter((ma) => ma.role_id === ownerRole.id)
      .map((ma) => `${ma.module_id}:${ma.action_id}`);
    expect(ownerAccessKeys).toEqual([
      'mod-dash:act-view',
      'mod-dash:act-delete',
      'mod-payroll:act-view',
      'mod-emp:act-view',
    ]);
    expect(savedSubs[0]).toMatchObject({
      organization_id: 'org-new',
      enterprise_id: 'ent-new',
      plan_id: 'plan-std',
      is_trial: true,
    });
  });

  it('rejects setupCompany when non-platform actor attempts setup for another user_id', async () => {
    await expect(
      service.setupCompany(
        { user_id: 'u-victim', name: 'Acme', subdomain: 'acme' } as any,
        {
          userId: 'u-attacker',
          enterpriseId: 'ent-1',
          organizationId: 'org-1',
          appId: 'app-1',
          isPlatformAdmin: false,
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('enforces organization/enterprise isolation in findOne for non-platform admins', async () => {
    orgRepo.findById = jest.fn().mockResolvedValueOnce({
      id: 'org-other',
      enterprise_id: 'ent-other',
    });

    await expect(
      service.findOne('org-other', {
        userId: 'u-1',
        enterpriseId: 'ent-1',
        organizationId: 'org-1',
        appId: 'app-1',
        isPlatformAdmin: false,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
