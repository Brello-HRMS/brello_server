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
): MethodDecorator & ClassDecorator =>
  SetMetadata(PERMISSION_KEY, {
    moduleCode,
    actionName,
  } as PermissionRequirement);
