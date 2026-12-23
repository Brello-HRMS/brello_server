import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  DataSource,
  EntitySubscriberInterface,
  InsertEvent,
  QueryRunner,
  RemoveEvent,
  SoftRemoveEvent,
  TransactionCommitEvent,
  UpdateEvent,
} from 'typeorm';
import { UserRoleMap } from '../entities/user-role-map.entity';
import { Role } from '../../role/entities/role.entity';
import { RoleApp } from '../../role/entities/role-app.entity';
import { ModuleAccess } from '../../app-module/entities/module-access.entity';
import { AppModule } from '../../app-module/entities/app-module.entity';
import { Action } from '../../app-module/entities/action.entity';
import { OrganizationSubscription } from '../../plan/entities/organization-subscription.entity';
import { PlanModule } from '../../plan/entities/plan-module.entity';
import { PlanModuleAction } from '../../plan/entities/plan-module-action.entity';
import { invalidatePermissionCache } from '../services/permission-resolver.service';

/** Entities whose rows feed PermissionResolverService.resolve(). */
const PERMISSION_ENTITIES = new Set<unknown>([
  UserRoleMap,
  Role,
  RoleApp,
  ModuleAccess,
  AppModule,
  Action,
  OrganizationSubscription,
  PlanModule,
  PlanModuleAction,
]);

/**
 * Clears the resolved-permission cache whenever a role, role mapping, module
 * access, module, action, plan module or subscription row is written through
 * TypeORM (repository or query builder). Inside a transaction it clears again
 * on commit, so a lookup made between the write and the commit is not kept.
 * Raw SQL writes are not seen; the cache's short TTL covers those.
 */
@Injectable()
export class PermissionCacheSubscriber implements EntitySubscriberInterface {
  private readonly dirtyRunners = new WeakSet<QueryRunner>();

  constructor(@InjectDataSource() dataSource: DataSource) {
    dataSource.subscribers.push(this);
  }

  afterInsert(event: InsertEvent<unknown>): void {
    this.onWrite(event.metadata?.target, event.queryRunner);
  }

  afterUpdate(event: UpdateEvent<unknown>): void {
    this.onWrite(event.metadata?.target, event.queryRunner);
  }

  afterRemove(event: RemoveEvent<unknown>): void {
    this.onWrite(event.metadata?.target, event.queryRunner);
  }

  afterSoftRemove(event: SoftRemoveEvent<unknown>): void {
    this.onWrite(event.metadata?.target, event.queryRunner);
  }

  afterTransactionCommit(event: TransactionCommitEvent): void {
    if (this.dirtyRunners.has(event.queryRunner)) {
      this.dirtyRunners.delete(event.queryRunner);
      invalidatePermissionCache();
    }
  }

  private onWrite(target: unknown, queryRunner?: QueryRunner): void {
    if (!PERMISSION_ENTITIES.has(target)) return;
    invalidatePermissionCache();
    if (queryRunner?.isTransactionActive) this.dirtyRunners.add(queryRunner);
  }
}
