import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import { UserRoleMap } from '../entities/user-role-map.entity';
import { ModuleAccess } from '../../app-module/entities/module-access.entity';
import { AppModule } from '../../app-module/entities/app-module.entity';
import {
  OrganizationSubscription,
  SubscriptionStatus,
} from '../../plan/entities/organization-subscription.entity';
import { PlanModule } from '../../plan/entities/plan-module.entity';
import { PlanModuleAction } from '../../plan/entities/plan-module-action.entity';
import { Status } from '../../../common/enums';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { onCacheInvalidation } from '../../../common/cache/cache-bus';

/** Cache-bus name cleared when anything feeding permissions changes. */
export const PERMISSION_CACHE_NAME = 'permissions';

/** Map of moduleId → { actionName → granted } */
export type PermissionMap = Map<string, Map<string, boolean>>;

/** Extended permission map with module metadata for menu building */
export interface ResolvedModule {
  id: string;
  name: string;
  /** Stable code used for permission lookups (e.g. LEAVE_MGMT) */
  code: string;
  /** WBS code — used only for hierarchy/ordering */
  wbs_code: string;
  parent_id: string | null;
  app_id: string;
  actions: Set<string>;
  icon?: string;
  path?: string;
  /** Menu layout; null/absent when the module isn't arranged */
  menu_parent_id?: string | null;
  menu_label?: string | null;
  menu_order?: number | null;
  menu_area?: string | null;
}

export interface PermissionResult {
  /** Flat map: moduleId → Set<actionName> (only accessible) */
  permissions: Map<string, Set<string>>;
  /** All resolved modules with their accessible actions */
  modules: ResolvedModule[];
  /**
   * Menu groups the modules above sit under. For display only: a group listed
   * here gives no access, so it must never be used for permission checks.
   */
  menuGroups?: ResolvedModule[];
  /** The planId used for restriction (null if no subscription found) */
  planId: string | null;
}

/**
 * Short-lived, per-process cache of resolved permissions.
 *
 * AccessGuard can call hasPermission several times per request (module ×
 * action), and the webapp fires many requests in parallel on page load. Each
 * uncached resolve costs ~5–7 queries, so results are cached per
 * (user, org, app) and concurrent lookups share one promise.
 * PermissionCacheSubscriber clears it on every TypeORM write to roles, role
 * apps, role mappings, module access, modules, actions, plan modules or
 * subscriptions (no raw-SQL writes to those tables exist outside migrations
 * and seeds), and the cache bus clears it on the other server processes. The
 * TTL only bounds staleness when Redis is down or a subscription expires.
 */
const PERMISSION_CACHE_TTL_MS = 60_000;
const PERMISSION_CACHE_MAX_ENTRIES = 2_000;
const permissionCache = new Map<
  string,
  { expiresAt: number; value: Promise<PermissionResult> }
>();

/** Drop cached permissions (all, or only those of one organization). */
export function invalidatePermissionCache(organizationId?: string): void {
  if (!organizationId) {
    permissionCache.clear();
    return;
  }
  const marker = `:${organizationId}:`;
  for (const key of permissionCache.keys()) {
    if (key.includes(marker)) permissionCache.delete(key);
  }
}

onCacheInvalidation(PERMISSION_CACHE_NAME, () => invalidatePermissionCache());

/**
 * PermissionResolverService
 *
 * Core engine for resolving a user's effective permissions within an app.
 *
 * Resolution flow:
 * 1. Fetch roles for userId × organizationId × appId
 * 2. OR-aggregate role-based module_access entries
 * 3. Fetch active plan for the organization
 * 4. AND-restrict against plan_module + plan_module_action
 * 5. WBS hierarchy propagation (child access ⟹ parent view)
 * 6. Strip modules with no effective actions
 * 7. Return PermissionResult
 */
@Injectable()
export class PermissionResolverService {
  private readonly logger = new Logger(PermissionResolverService.name);

  constructor(
    @InjectRepository(UserRoleMap)
    private readonly userRoleMapRepo: Repository<UserRoleMap>,

    @InjectRepository(ModuleAccess)
    private readonly moduleAccessRepo: Repository<ModuleAccess>,

    @InjectRepository(AppModule)
    private readonly appModuleRepo: Repository<AppModule>,

    @InjectRepository(OrganizationSubscription)
    private readonly subscriptionRepo: Repository<OrganizationSubscription>,

    @InjectRepository(PlanModule)
    private readonly planModuleRepo: Repository<PlanModule>,

    @InjectRepository(PlanModuleAction)
    private readonly planModuleActionRepo: Repository<PlanModuleAction>,
  ) {}

  // ─── Public API ─────────────────────────────────────────────────────────────

  /**
   * Resolve effective permissions for a user within a specific app.
   */
  async resolve(user: LoggedInUser): Promise<PermissionResult> {
    const key = `${user.userId}:${user.organizationId}:${user.appId}`;
    const now = Date.now();
    const hit = permissionCache.get(key);
    if (hit && hit.expiresAt > now) return hit.value;

    const value = this.resolveUncached(user);
    if (permissionCache.size >= PERMISSION_CACHE_MAX_ENTRIES) {
      const oldest = permissionCache.keys().next().value;
      if (oldest !== undefined) permissionCache.delete(oldest);
    }
    permissionCache.set(key, {
      expiresAt: now + PERMISSION_CACHE_TTL_MS,
      value,
    });
    // Never keep a failed lookup.
    value.catch(() => {
      if (permissionCache.get(key)?.value === value)
        permissionCache.delete(key);
    });
    return value;
  }

  private async resolveUncached(user: LoggedInUser): Promise<PermissionResult> {
    const { userId, organizationId, appId } = user;

    // Step 1: plan + active roles for this user in this org + app (including role_apps)
    const [planId, activeRoles] = await Promise.all([
      this.getActivePlanId(organizationId),
      this.getRolesForUser(userId, organizationId, appId),
    ]);
    if (!activeRoles.length) {
      return this.emptyResult(planId);
    }

    const roleIds = [...new Set(activeRoles.map((r) => r.roleId))];
    const isOwner = activeRoles.some(
      (r) =>
        (r.roleCode ?? '').toUpperCase() === 'OWNER' ||
        (r.roleName ?? '').toUpperCase() === 'OWNER',
    );

    // Step 2: Role-based permissions.
    // An org OWNER with an active/trial/grace plan receives full access to every
    // module & action in this app before applyPlanRestrictions narrows it strictly
    // to the chosen subscription plan.
    const ownerFullAccess = isOwner && !!planId;
    const [allModules, ownerActionNames, roleAggregate] = await Promise.all([
      this.appModuleRepo.find({
        where: { app_id: appId, status: Status.ACTIVE },
        order: { wbs_code: 'ASC' },
      }),
      ownerFullAccess ? this.getAllActiveActionNames() : Promise.resolve([]),
      ownerFullAccess
        ? Promise.resolve(null)
        : this.aggregateRolePermissions(roleIds),
    ]);

    let rolePermissions: Map<string, Set<string>>;
    if (ownerActionNames.length > 0) {
      rolePermissions = new Map();
      for (const mod of allModules) {
        rolePermissions.set(mod.id, new Set(ownerActionNames));
      }
    } else {
      rolePermissions =
        roleAggregate ?? (await this.aggregateRolePermissions(roleIds));
    }

    // Step 3 & 4: Apply plan restrictions (AND logic)
    const planRestricted = await this.applyPlanRestrictions(
      rolePermissions,
      planId,
    );

    // Step 5 & 6: WBS propagation and load module metadata
    return {
      ...this.buildModuleResult(allModules, planRestricted),
      planId,
    };
  }

  /**
   * Check if a user has a specific action on a module (by module code).
   */

  async hasPermission(
    user: LoggedInUser,
    moduleCode: string,
    actionName: string,
  ): Promise<boolean> {
    const resolved = await this.resolve(user);
    for (const mod of resolved.modules) {
      if (mod.code === moduleCode) {
        // Case-insensitive check
        return [...mod.actions].some(
          (a) => a.toLowerCase() === actionName.toLowerCase(),
        );
      }
    }
    return false;
  }

  // ─── Private Helpers ─────────────────────────────────────────────────────────

  private emptyResult(planId: string | null): PermissionResult {
    return { permissions: new Map(), modules: [], planId };
  }

  /** Step 1 — get active roles for user within this org + app (primary app_id or role_apps) */
  private async getRolesForUser(
    userId: string,
    organizationId: string,
    appId: string,
  ): Promise<{ roleId: string; roleName?: string; roleCode?: string }[]> {
    // Without a valid org + app context there are no app-scoped roles. Guard here
    // so an empty-string (or missing) appId/organizationId never reaches a uuid
    // comparison, which throws Postgres 22P02 ("invalid input syntax for type uuid")
    // and 400s the whole menu/permission resolution.
    if (!userId || !organizationId || !appId) {
      return [];
    }
    return this.userRoleMapRepo
      .createQueryBuilder('urm')
      .innerJoin('urm.role', 'role')
      .leftJoin('role.roleApps', 'roleApp')
      .select('urm.role_id', 'roleId')
      .addSelect('role.name', 'roleName')
      .addSelect('role.code', 'roleCode')
      .where('urm.user_id = :userId', { userId })
      .andWhere('urm.organization_id = :organizationId', { organizationId })
      .andWhere('(role.app_id = :appId OR roleApp.app_id = :appId)', { appId })
      .andWhere('role.status = :status', {
        status: Status.ACTIVE,
      })
      .distinct(true)
      .getRawMany<{ roleId: string; roleName?: string; roleCode?: string }>();
  }

  /** Fetch all active system action names */
  private async getAllActiveActionNames(): Promise<string[]> {
    const rows = await this.moduleAccessRepo.manager
      .createQueryBuilder()
      .select(['a.name as name'])
      .from('actions', 'a')
      .where('a.status = :status', { status: Status.ACTIVE })
      .getRawMany<{ name: string }>();
    return rows.map((r) => r.name).filter(Boolean);
  }

  /** Step 2 — OR-aggregate: moduleId → actionId → true if ANY role grants it */
  private async aggregateRolePermissions(
    roleIds: string[],
  ): Promise<Map<string, Set<string>>> {
    const accesses = await this.moduleAccessRepo
      .createQueryBuilder('ma')
      .innerJoinAndSelect('ma.action', 'action')
      .where('ma.role_id IN (:...roleIds)', { roleIds })
      .andWhere('ma.access_flag = true')
      .getMany();

    const map = new Map<string, Set<string>>();
    for (const access of accesses) {
      if (!map.has(access.module_id)) {
        map.set(access.module_id, new Set());
      }
      map.get(access.module_id)!.add(access.action.name);
    }
    return map;
  }

  /** Get the active plan ID for an organization */
  private async getActivePlanId(
    organizationId: string,
  ): Promise<string | null> {
    const now = new Date();
    const sub = await this.subscriptionRepo.findOne({
      where: [
        {
          organization_id: organizationId,
          status: Status.ACTIVE,
          sub_status: SubscriptionStatus.ACTIVE,
        },
        {
          organization_id: organizationId,
          status: Status.ACTIVE,
          sub_status: SubscriptionStatus.TRIAL,
        },
        {
          organization_id: organizationId,
          status: Status.ACTIVE,
          sub_status: SubscriptionStatus.GRACE,
        },
      ],
      order: { created_at: 'DESC' },
    });
    if (!sub) return null;
    if (sub.sub_status === SubscriptionStatus.GRACE) {
      if (sub.grace_period_ends_at && sub.grace_period_ends_at < now) {
        return null;
      }
      return sub.plan_id;
    }
    if (sub.end_date && sub.end_date < now) return null;
    return sub.plan_id;
  }

  /**
   * Step 3 & 4 — Apply plan restrictions:
   * - Only include modules that are plan-enabled
   * - AND restrict actions with plan_module_action
   */
  private async applyPlanRestrictions(
    rolePermissions: Map<string, Set<string>>,
    planId: string | null,
  ): Promise<Map<string, Set<string>>> {
    if (!planId) {
      // No plan found → no plan restrictions applied (pass everything through)
      return rolePermissions;
    }

    const moduleIds = [...rolePermissions.keys()];
    if (!moduleIds.length) return new Map();

    // Fetch which modules are enabled under this plan
    const enabledPlanModules = await this.planModuleRepo.find({
      where: {
        plan_id: planId,
        module_id: In(moduleIds),
        enabled: true,
        status: Status.ACTIVE,
      },
    });
    const enabledModuleIds = new Set(
      enabledPlanModules.map((pm) => pm.module_id),
    );

    // Fetch allowed actions per module for this plan
    const planActions = await this.planModuleActionRepo.find({
      where: {
        plan_id: planId,
        module_id: In(moduleIds),
        enabled: true,
        status: Status.ACTIVE,
      },
    });

    // Build plan-allowed action map: moduleId → Set<actionId>
    // (action_id here; we need to join to get name — handled below via moduleAccess.action entity)
    const planActionMap = new Map<string, Set<string>>();
    for (const pa of planActions) {
      if (!planActionMap.has(pa.module_id)) {
        planActionMap.set(pa.module_id, new Set());
      }
      // Note: plan_module_action stores action_id; we need action names.
      // So we load them via action entity.
    }

    // Efficiently get action names for plan actions
    const planActionIds = [...new Set(planActions.map((a) => a.action_id))];
    const actionNameMap = await this.getActionNames(planActionIds);

    // Rebuild planActionMap with action names
    planActionMap.clear();
    for (const pa of planActions) {
      if (!planActionMap.has(pa.module_id)) {
        planActionMap.set(pa.module_id, new Set());
      }
      const actionName = actionNameMap.get(pa.action_id);
      if (actionName) {
        planActionMap.get(pa.module_id)!.add(actionName);
      }
    }

    // Intersect role permissions WITH plan restrictions
    const result = new Map<string, Set<string>>();
    for (const [moduleId, roleActions] of rolePermissions.entries()) {
      // Module must be enabled in plan
      if (!enabledModuleIds.has(moduleId)) continue;

      const planAllowed = planActionMap.get(moduleId);
      let effectiveActions: Set<string>;

      if (!planAllowed || planAllowed.size === 0) {
        // Plan has no action restrictions for this module → allow all role actions
        effectiveActions = new Set(roleActions);
      } else {
        // Intersect role actions AND plan-allowed actions (case-insensitive)
        const planAllowedLower = new Set(
          [...planAllowed].map((a) => a.toLowerCase()),
        );
        effectiveActions = new Set(
          [...roleActions].filter((a) => planAllowedLower.has(a.toLowerCase())),
        );
      }

      if (effectiveActions.size > 0) {
        result.set(moduleId, effectiveActions);
      }
    }

    return result;
  }

  /** Fetch action names for given action IDs */
  private async getActionNames(
    actionIds: string[],
  ): Promise<Map<string, string>> {
    if (!actionIds.length) return new Map();
    const rows = await this.moduleAccessRepo.manager
      .createQueryBuilder()
      .select(['a.id as id', 'a.name as name'])
      .from('actions', 'a')
      .where('a.id IN (:...actionIds)', { actionIds })
      .getRawMany<{ id: string; name: string }>();
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  /**
   * Step 5 & 6 — WBS hierarchy propagation:
   * If a child module has access, ensure its parent has at minimum 'view'.
   * Remove modules with no effective actions.
   */
  private buildModuleResult(
    allModules: AppModule[],
    effectivePermissions: Map<string, Set<string>>,
  ): PermissionResult {
    const moduleById = new Map(allModules.map((m) => [m.id, m]));

    // Propagate child access → parent must have 'view'
    for (const [moduleId] of effectivePermissions.entries()) {
      const mod = moduleById.get(moduleId);
      if (mod?.parent_id) {
        if (!effectivePermissions.has(mod.parent_id)) {
          effectivePermissions.set(mod.parent_id, new Set(['view']));
        } else {
          effectivePermissions.get(mod.parent_id)!.add('view');
        }
      }
    }

    const toResolved = (
      mod: AppModule,
      actions: Set<string>,
    ): ResolvedModule => ({
      id: mod.id,
      name: mod.name,
      code: mod.code,
      wbs_code: mod.wbs_code,
      parent_id: mod.parent_id ?? null,
      app_id: mod.app_id,
      actions,
      icon: mod.icon,
      path: mod.path,
      menu_parent_id: mod.menu_parent_id ?? null,
      menu_label: mod.menu_label ?? null,
      menu_order: mod.menu_order ?? null,
      menu_area: mod.menu_area ?? null,
    });

    // Build output
    const resolvedModules: ResolvedModule[] = [];
    for (const mod of allModules) {
      const actions = effectivePermissions.get(mod.id);
      if (actions && actions.size > 0) {
        resolvedModules.push(toResolved(mod, actions));
      }
    }

    const groupIds = new Set(
      resolvedModules.map((m) => m.menu_parent_id).filter(Boolean),
    );
    const menuGroups = allModules
      .filter((m) => groupIds.has(m.id))
      .map((m) => toResolved(m, new Set()));

    return {
      permissions: effectivePermissions,
      modules: resolvedModules,
      menuGroups,
      planId: null, // filled by caller when needed
    };
  }
}
