import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { UserRoleMap } from '../entities/user-role-map.entity';
import { Role } from '../../role/entities/role.entity';
import { RoleApp } from '../../role/entities/role-app.entity';
import { ModuleAccess } from '../../app-module/entities/module-access.entity';
import { AppModule } from '../../app-module/entities/app-module.entity';
import { Action } from '../../app-module/entities/action.entity';
import { App } from '../../app/entities/app.entity';
import { OrganizationSubscription } from '../../plan/entities/organization-subscription.entity';
import { PlanModule } from '../../plan/entities/plan-module.entity';
import { PlanModuleAction } from '../../plan/entities/plan-module-action.entity';
import { CacheInvalidationSubscriber } from '../../../common/cache/cache-invalidation.subscriber';
import { PERMISSION_CACHE_NAME } from '../services/permission-resolver.service';

/**
 * Entities whose rows feed PermissionResolverService.resolve() and the
 * per-user app list (getUserAvailableApps).
 */
const PERMISSION_ENTITIES = new Set<unknown>([
  UserRoleMap,
  Role,
  RoleApp,
  ModuleAccess,
  AppModule,
  Action,
  App,
  OrganizationSubscription,
  PlanModule,
  PlanModuleAction,
]);

/**
 * Clears the resolved-permission and app-list caches, here and on every
 * other server process, whenever a role, role mapping, role app, module
 * access, module, action, app, plan module or subscription row is written
 * through TypeORM.
 */
@Injectable()
export class PermissionCacheSubscriber extends CacheInvalidationSubscriber {
  constructor(@InjectDataSource() dataSource: DataSource) {
    super(dataSource, PERMISSION_ENTITIES, [PERMISSION_CACHE_NAME]);
  }
}
