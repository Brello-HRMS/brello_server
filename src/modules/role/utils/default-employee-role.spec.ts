import { EntityManager } from 'typeorm';
import { ensureDefaultEmployeeRole } from './default-employee-role';
import { Role } from '../entities/role.entity';
import { App } from '../../app/entities/app.entity';
import { AppModule } from '../../app-module/entities/app-module.entity';
import { Action } from '../../app-module/entities/action.entity';
import { ModuleAccess } from '../../app-module/entities/module-access.entity';
import { EnterpriseApp } from '../../enterprise/entities/enterprise-app.entity';
import { PlanModule } from '../../plan/entities/plan-module.entity';

function buildManager(opts: { roles?: Partial<Role>[] } = {}) {
  const saved: { roles: any[]; roleApps: any[]; access: any[] } = {
    roles: [],
    roleApps: [],
    access: [],
  };
  const data = new Map<unknown, unknown[]>([
    [Role, opts.roles ?? []],
    [
      App,
      [
        { id: 'app-admin', name: 'ADMIN' },
        { id: 'app-emp', name: 'EMPLOYEE' },
      ],
    ],
    [
      EnterpriseApp,
      [
        { app_id: 'app-admin', enterprise_id: 'ent-1' },
        { app_id: 'app-emp', enterprise_id: 'ent-1' },
      ],
    ],
    [
      AppModule,
      [
        { id: 'm-dash', code: 'DASH', app_id: 'app-admin' },
        { id: 'm-ts', code: 'EMP_TIMESHEET', app_id: 'app-emp' },
        { id: 'm-ann', code: 'ANNOUNCEMENT', app_id: 'app-emp' },
        { id: 'm-off', code: 'EMP_PAYSLIP', app_id: 'app-emp' },
      ],
    ],
    [
      Action,
      ['view', 'create', 'edit', 'update', 'delete', 'approve'].map((n) => ({
        id: `a-${n}`,
        name: n.toUpperCase(),
      })),
    ],
    [
      PlanModule,
      [
        { module_id: 'm-dash', enabled: true },
        { module_id: 'm-ts', enabled: true },
        { module_id: 'm-ann', enabled: true },
        { module_id: 'm-off', enabled: false },
      ],
    ],
  ]);
  const manager = {
    find: jest.fn(async (entity: unknown) => data.get(entity) ?? []),
    create: jest.fn((_entity: unknown, obj: object) => ({ ...obj })),
    save: jest.fn(async (entityOrObj: any, maybe?: any) => {
      if (entityOrObj === ModuleAccess) {
        saved.access.push(...maybe);
        return maybe;
      }
      if ('role_id' in entityOrObj) {
        saved.roleApps.push(entityOrObj);
        return entityOrObj;
      }
      const role = { ...entityOrObj, id: 'role-emp' };
      saved.roles.push(role);
      return role;
    }),
  };
  return { manager: manager as unknown as EntityManager, saved };
}

describe('ensureDefaultEmployeeRole', () => {
  it('returns the existing Employee role without creating one', async () => {
    const { manager, saved } = buildManager({
      roles: [{ id: 'r1', name: 'Employee', code: 'EMPLOYEE' }],
    });
    const role = await ensureDefaultEmployeeRole(manager, {
      organizationId: 'org-1',
      enterpriseId: 'ent-1',
      planId: 'plan-1',
    });
    expect(role.id).toBe('r1');
    expect(saved.roles).toHaveLength(0);
  });

  it('creates a self-service role on both apps, limited to the plan, with no approve rights', async () => {
    const { manager, saved } = buildManager();
    const role = await ensureDefaultEmployeeRole(manager, {
      organizationId: 'org-1',
      enterpriseId: 'ent-1',
      planId: 'plan-1',
    });

    expect(role).toMatchObject({
      name: 'Employee',
      code: 'EMPLOYEE',
      app_id: 'app-emp',
      organization_id: 'org-1',
    });
    expect(saved.roleApps.map((ra) => ra.app_id).sort()).toEqual([
      'app-admin',
      'app-emp',
    ]);

    const keys = saved.access.map((a) => `${a.module_id}:${a.action_id}`);
    expect(keys).toEqual(
      expect.arrayContaining([
        'm-dash:a-view',
        'm-ts:a-view',
        'm-ts:a-create',
        'm-ts:a-delete',
        'm-ann:a-view',
      ]),
    );
    // Shared admin code: view only. Module off in the plan: nothing.
    expect(keys).not.toContain('m-ann:a-create');
    expect(keys.some((k) => k.startsWith('m-off:'))).toBe(false);
    expect(keys.some((k) => k.endsWith(':a-approve'))).toBe(false);
  });
});
