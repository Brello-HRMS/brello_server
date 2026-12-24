import { SetMetadata } from '@nestjs/common';

export const PERMISSION_KEY = 'require_permission';

export interface PermissionRequirement {
  /** Module code or list of acceptable module codes (e.g., 'LEAVE', ['REIMBURSEMENT', 'EMP_REIMBURSEMENT']). WBS is for hierarchy only. */
  moduleCode: string | string[];
  /** Action name or list of acceptable action names (e.g., 'view', ['update', 'edit']) */
  actionName: string | string[];
}

/**
 * @RequirePermission decorator
 *
 * Use on any route handler to enforce RBAC access.
 *
 * Example:
 *   @RequirePermission('LEAVE', 'view')
 *   @RequirePermission(['REIMBURSEMENT', 'EMP_REIMBURSEMENT'], 'view')
 *
 * Guards: Must be combined with @UseGuards(JwtAuthGuard, AccessGuard)
 * or apply AccessGuard globally.
 */
export const RequirePermission = (
  moduleCode: string | string[],
  actionName: string | string[],
): MethodDecorator & ClassDecorator => {
  recordCheckedPermission(moduleCode, actionName);
  return SetMetadata(PERMISSION_KEY, {
    moduleCode,
    actionName,
  } as PermissionRequirement);
};

/**
 * Every (module code → action names) pair some route checks, filled in as the
 * controllers load. The role permission editor uses it to hide actions that
 * nothing checks (e.g. "Dashboard – Clone").
 */
const checkedPermissions = new Map<string, Set<string>>();

function recordCheckedPermission(
  moduleCode: string | string[],
  actionName: string | string[],
): void {
  const codes = Array.isArray(moduleCode) ? moduleCode : [moduleCode];
  const actions = Array.isArray(actionName) ? actionName : [actionName];
  for (const code of codes) {
    const set = checkedPermissions.get(code) ?? new Set<string>();
    for (const action of actions) set.add(action.toLowerCase());
    checkedPermissions.set(code, set);
  }
}

/** Action names (lower case) that server routes check for a module code. */
export function getServerCheckedActions(moduleCode: string): Set<string> {
  return checkedPermissions.get(moduleCode) ?? new Set<string>();
}
