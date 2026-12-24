import { ForbiddenException } from '@nestjs/common';
import { Status } from 'src/common/enums';
import { UserRoleMap } from 'src/modules/rbac/entities/user-role-map.entity';
import { Role } from 'src/modules/role/entities/role.entity';
import { Repository } from 'typeorm';
import { onCacheInvalidation } from 'src/common/cache/cache-bus';
import { PERMISSION_CACHE_NAME } from 'src/modules/rbac/services/permission-resolver.service';

function determineDefaultApp(
  lastAccessAppId: string | null,
  availableApps: { id: string; name: string; priority: number }[],
): string {
  if (
    lastAccessAppId &&
    availableApps.some((app) => app.id === lastAccessAppId)
  ) {
    return lastAccessAppId;
  }
  return availableApps.length > 0 ? availableApps[0].id : '';
}

type AppRow = { id: string; name: string; priority: number };
type UserApps = { hasRoles: boolean; apps: AppRow[] };

/**
 * Per-process cache of each user's app list (/auth/apps runs on every page
 * load). Cleared with the permission cache whenever roles, role apps, role
 * mappings or apps change (PermissionCacheSubscriber + cache bus).
 */
const USER_APPS_CACHE_TTL_MS = 60_000;
const USER_APPS_CACHE_MAX_ENTRIES = 5_000;
const userAppsCache = new Map<
  string,
  { expiresAt: number; value: Promise<UserApps> }
>();
onCacheInvalidation(PERMISSION_CACHE_NAME, () => userAppsCache.clear());

async function loadUserApps(
  userId: string,
  organizationId: string,
  userRoleMapRepository: Repository<UserRoleMap>,
): Promise<UserApps> {
  const hasRolesQuery = userRoleMapRepository
    .createQueryBuilder('urm')
    .innerJoin('urm.role', 'role')
    .where('urm.user_id = :userId', { userId })
    .andWhere('urm.organization_id = :orgId', { orgId: organizationId })
    .andWhere('role.status = :roleStatus', { roleStatus: Status.ACTIVE })
    .getCount();

  const params = {
    userId,
    orgId: organizationId,
    roleStatus: Status.ACTIVE,
    appStatus: Status.ACTIVE,
  };

  // Query 1: apps via role.app_id (primary)
  const primaryAppsQuery: Promise<AppRow[]> = userRoleMapRepository
    .createQueryBuilder('urm')
    .select('app.id', 'id')
    .addSelect('app.name', 'name')
    .addSelect('app.priority', 'priority')
    .innerJoin('urm.role', 'role')
    .innerJoin('role.app', 'app')
    .where('urm.user_id = :userId', params)
    .andWhere('urm.organization_id = :orgId', params)
    .andWhere('role.status = :roleStatus', params)
    .andWhere('app.status = :appStatus', params)
    .distinct(true)
    .getRawMany();

  // Query 2: extra apps via role_apps junction table on org role
  const extraAppsQuery: Promise<AppRow[]> = userRoleMapRepository
    .createQueryBuilder('urm')
    .select('extraApp.id', 'id')
    .addSelect('extraApp.name', 'name')
    .addSelect('extraApp.priority', 'priority')
    .innerJoin('urm.role', 'role')
    .innerJoin('role.roleApps', 'roleApp')
    .innerJoin('roleApp.app', 'extraApp')
    .where('urm.user_id = :userId', params)
    .andWhere('urm.organization_id = :orgId', params)
    .andWhere('role.status = :roleStatus', params)
    .andWhere('extraApp.status = :appStatus', params)
    .distinct(true)
    .getRawMany();

  // Query 3: apps from matching platform template role's role_apps
  // Handles existing org roles cloned before role_apps were introduced
  const templateAppsQuery: Promise<AppRow[]> = userRoleMapRepository
    .createQueryBuilder('urm')
    .select('tplApp.id', 'id')
    .addSelect('tplApp.name', 'name')
    .addSelect('tplApp.priority', 'priority')
    .innerJoin('urm.role', 'orgRole')
    .innerJoin(
      Role,
      'tplRole',
      'tplRole.name = orgRole.name AND tplRole.organization_id IS NULL AND tplRole.status = :tplStatus',
      { tplStatus: Status.ACTIVE },
    )
    .innerJoin('tplRole.roleApps', 'tplRoleApp')
    .innerJoin('tplRoleApp.app', 'tplApp')
    .where('urm.user_id = :userId', params)
    .andWhere('urm.organization_id = :orgId', params)
    .andWhere('orgRole.status = :roleStatus', params)
    .andWhere('tplApp.status = :appStatus', params)
    .distinct(true)
    .getRawMany();

  // The four lookups are independent: run them together.
  const [hasRoles, primaryApps, extraApps, templateApps] = await Promise.all([
    hasRolesQuery,
    primaryAppsQuery,
    extraAppsQuery,
    templateAppsQuery,
  ]);

  const appMap = new Map<
    string,
    { id: string; name: string; priority: number }
  >();
  for (const row of [...primaryApps, ...extraApps, ...templateApps]) {
    if (!appMap.has(row.id)) {
      appMap.set(row.id, {
        id: row.id,
        name: row.name,
        priority: Number(row.priority),
      });
    }
  }

  return {
    hasRoles: hasRoles > 0,
    apps: [...appMap.values()].sort((a, b) => a.priority - b.priority),
  };
}

async function getUserAvailableApps(
  userId: string,
  organizationId: string,
  isPlatformAdmin: boolean,
  userRoleMapRepository: Repository<UserRoleMap>,
): Promise<AppRow[]> {
  const key = `${userId}:${organizationId}`;
  const now = Date.now();
  let entry = userAppsCache.get(key);
  if (!entry || entry.expiresAt <= now) {
    const value = loadUserApps(userId, organizationId, userRoleMapRepository);
    if (userAppsCache.size >= USER_APPS_CACHE_MAX_ENTRIES) {
      const oldest = userAppsCache.keys().next().value;
      if (oldest !== undefined) userAppsCache.delete(oldest);
    }
    entry = { expiresAt: now + USER_APPS_CACHE_TTL_MS, value };
    userAppsCache.set(key, entry);
    // Never keep a failed lookup.
    value.catch(() => {
      if (userAppsCache.get(key)?.value === value) userAppsCache.delete(key);
    });
  }

  const { hasRoles, apps } = await entry.value;
  if (!hasRoles && !isPlatformAdmin) {
    throw new ForbiddenException(
      'No active roles assigned. Contact your administrator.',
    );
  }
  // Callers may reorder or mutate; hand out copies.
  return apps.map((a) => ({ ...a }));
}

export { determineDefaultApp, getUserAvailableApps };
