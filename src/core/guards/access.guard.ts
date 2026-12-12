import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  PERMISSION_KEY,
  PermissionRequirement,
} from './require-permission.decorator';
import { PermissionResolverService } from '../../modules/rbac/services/permission-resolver.service';
import type { JwtPayload } from '../../modules/auth/interfaces/jwt-payload.interface';

/**
 * AccessGuard
 *
 * Enforces RBAC permissions on routes decorated with @RequirePermission.
 *
 * Must be used AFTER JwtAuthGuard (so that request.user is populated).
 *
 * Usage:
 *   @UseGuards(JwtAuthGuard, AccessGuard)
 *   @RequirePermission('1.2', 'create')
 *
 * Flow:
 *   1. Read module code + action name from route metadata
 *   2. Extract userId, organizationId, appId from request.user (JWT payload)
 *   3. Call PermissionResolverService.hasPermission(...)
 *   4. Throw 403 Forbidden if permission is denied
 */
@Injectable()
export class AccessGuard implements CanActivate {
  private readonly logger = new Logger(AccessGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly permissionResolver: PermissionResolverService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requirement = this.reflector.getAllAndOverride<PermissionRequirement>(
      PERMISSION_KEY,
      [context.getHandler(), context.getClass()],
    );

    // No @RequirePermission → allow (guard is a no-op)
    if (!requirement) {
      return true;
    }

    const request = context.switchToHttp().getRequest<{ user: JwtPayload }>();
    const user = request.user;

    // Platform admins bypass all role-based permission checks
    if (user?.isPlatformAdmin) {
      return true;
    }

    if (!user?.userId || !user?.organizationId || !user?.appId) {
      throw new ForbiddenException('Authentication context is missing.');
    }

    const LEGACY_MODULE_ALIASES: Record<string, string[]> = {
      LEAVE_BALANCE: ['LEAVE_BALANCES'],
      LEAVE_HOLIDAYS: ['HOLIDAY'],
      LEAVE_SETUP: ['ORG_LEAVE'],
      PROJECT_CLIENTS: ['PROJ_CLIENTS'],
      PROJECT_PROJECTS: ['PROJ_PROJECTS'],
      PAYROLL_OVERVIEW: ['PAY_LISTING', 'PAY_PROCESS', 'PAY_PAYSLIP'],
      ATTENDANCE_SETUP: ['ATTENDANCE', 'ORG_ATTENDANCE'],
      ATTENDANCE_DAILY: ['ATT_DAILY'],
      BILLING_INVOICE: ['BILLING_INVOICES'],
      EMP_PROFILE_ADMIN: ['EMP_PROFILE'],
    };

    const { moduleCode, actionName } = requirement;
    const rawCodes = Array.isArray(moduleCode) ? moduleCode : [moduleCode];
    const moduleCodes = Array.from(
      new Set(
        rawCodes.flatMap((c) => [c, ...(LEGACY_MODULE_ALIASES[c] ?? [])]),
      ),
    );

    let allowed = false;
    for (const code of moduleCodes) {
      if (await this.permissionResolver.hasPermission(user, code, actionName)) {
        allowed = true;
        break;
      }
    }

    if (!allowed) {
      const codeLabel = moduleCodes.join(' | ');
      this.logger.warn(
        `Access denied: user ${user.userId} cannot perform [${actionName}] on module [${codeLabel}]`,
      );
      throw new ForbiddenException(
        `You do not have permission to perform [${actionName}] on this resource.`,
      );
    }

    return true;
  }
}
