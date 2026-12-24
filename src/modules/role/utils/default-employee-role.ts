import { EntityManager, In } from 'typeorm';
import { Status } from '../../../common/enums';
import { Role } from '../entities/role.entity';
import { RoleApp } from '../entities/role-app.entity';
import { App } from '../../app/entities/app.entity';
import { AppModule } from '../../app-module/entities/app-module.entity';
import { Action } from '../../app-module/entities/action.entity';
import { ModuleAccess } from '../../app-module/entities/module-access.entity';
import { EnterpriseApp } from '../../enterprise/entities/enterprise-app.entity';
import { PlanModule } from '../../plan/entities/plan-module.entity';

/**
 * Self-service permissions for the default Employee role, by module code.
 * View-only on shared org content; create/update/delete only on the
 * employee's own records (timesheet, reimbursement, attendance, leave).
 * Nothing here grants an approve action or another person's data.
 */
const EMPLOYEE_GRANTS: Record<string, string[]> = {
  // Admin app
  DASH: ['view'],
  EMP_DIRECTORY: ['view'],
  ATTENDANCE_ME: ['view', 'create', 'edit', 'update'],
  LEAVE_HOLIDAYS: ['view'],
  ORG_POLICIES: ['view'],
  // Employee app
  EMP_DASHBOARD: ['view'],
  EMP_PROFILE: ['view', 'edit', 'update'],
  EMP_ATTENDANCE: ['view', 'create', 'edit', 'update'],
  EMP_LEAVE: ['view', 'create', 'edit', 'update', 'delete'],
  EMP_HOLIDAY: ['view'],
  EMP_PAYSLIP: ['view'],
  EMP_POLICY: ['view'],
  EMP_ANNOUNCEMENT: ['view'],
  EMP_LETTERS: ['view'],
  EMP_HR_LETTERS: ['view'],
  EMP_COMPANY_STRUCTURE: ['view'],
  EMP_PROJECT: ['view'],
  EMP_TIMESHEET: ['view', 'create', 'edit', 'update', 'delete'],
  EMP_REIMBURSEMENT: ['view', 'create', 'edit', 'update', 'delete'],
  // Shared codes: view only, since admin routes check the same code.
  ANNOUNCEMENT: ['view'],
  PROJECT_PROJECTS: ['view'],
};

export const DEFAULT_EMPLOYEE_ROLE_CODE = 'EMPLOYEE';

/**
 * Returns the organisation's Employee role, creating it when missing.
 *
 * New hires are mapped to it so they can sign in. Organisations created
 * before this existed had no such role, and every new hire got "No active
 * roles assigned".
 */
export async function ensureDefaultEmployeeRole(
  manager: EntityManager,
  params: {
    organizationId: string;
    enterpriseId: string | null;
    planId?: string | null;
  },
): Promise<Role> {
  const { organizationId, enterpriseId, planId } = params;

  const orgRoles = await manager.find(Role, {
    where: { organization_id: organizationId, status: Status.ACTIVE },
  });
  const existing = orgRoles.find(
    (r) =>
      (r.code ?? '').toUpperCase() === DEFAULT_EMPLOYEE_ROLE_CODE ||
      (r.name ?? '').toUpperCase() === DEFAULT_EMPLOYEE_ROLE_CODE,
  );
  if (existing) return existing;

  // The Admin and Employee apps this organisation subscribes to.
  const apps = await manager.find(App, {
    where: { name: In(['ADMIN', 'EMPLOYEE']), status: Status.ACTIVE },
  });
  let appIds = apps.map((a) => a.id);
  if (enterpriseId && appIds.length) {
    const subscribed = await manager.find(EnterpriseApp, {
      where: {
        enterprise_id: enterpriseId,
        app_id: In(appIds),
        status: Status.ACTIVE,
      },
    });
    if (subscribed.length) {
      const ids = new Set(subscribed.map((ea) => ea.app_id));
      appIds = appIds.filter((id) => ids.has(id));
    }
  }
  const employeeApp = apps.find(
    (a) => a.name === 'EMPLOYEE' && appIds.includes(a.id),
  );
  const primaryAppId = employeeApp?.id ?? appIds[0];
  if (!primaryAppId) {
    throw new Error('No Admin or Employee app is available for this plan.');
  }

  const role = await manager.save(
    manager.create(Role, {
      name: 'Employee',
      code: DEFAULT_EMPLOYEE_ROLE_CODE,
      app_id: primaryAppId,
      enterprise_id: enterpriseId ?? undefined,
      organization_id: organizationId,
      is_system_role: false,
      is_default: false,
      status: Status.ACTIVE,
      description:
        'Default role for new employees: their own attendance, leave, timesheets and claims, plus company info.',
    }),
  );

  for (const appId of appIds) {
    await manager.save(
      manager.create(RoleApp, { role_id: role.id, app_id: appId }),
    );
  }

  const [modules, actions, planModules] = await Promise.all([
    manager.find(AppModule, {
      where: {
        app_id: In(appIds),
        code: In(Object.keys(EMPLOYEE_GRANTS)),
        status: Status.ACTIVE,
      },
    }),
    manager.find(Action, { where: { status: Status.ACTIVE } }),
    planId
      ? manager.find(PlanModule, {
          where: { plan_id: planId, status: Status.ACTIVE },
        })
      : Promise.resolve([] as PlanModule[]),
  ]);
  const enabledInPlan = new Set(
    planModules.filter((pm) => pm.enabled).map((pm) => pm.module_id),
  );
  const actionIdByName = new Map(
    actions.map((a) => [a.name.toLowerCase(), a.id]),
  );

  const grants: ModuleAccess[] = [];
  for (const mod of modules) {
    if (planModules.length && !enabledInPlan.has(mod.id)) continue;
    for (const name of EMPLOYEE_GRANTS[mod.code] ?? []) {
      const actionId = actionIdByName.get(name);
      if (!actionId) continue;
      grants.push(
        manager.create(ModuleAccess, {
          role_id: role.id,
          module_id: mod.id,
          action_id: actionId,
          access_flag: true,
        }),
      );
    }
  }
  if (grants.length) await manager.save(ModuleAccess, grants);

  return role;
}
