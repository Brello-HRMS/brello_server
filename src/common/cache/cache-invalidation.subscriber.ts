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
import { invalidateCache } from './cache-bus';

/**
 * Base for TypeORM subscribers that clear named caches when rows of certain
 * entities are written through TypeORM (repository or query builder). Inside
 * a transaction it clears again on commit, so a lookup made between the write
 * and the commit is not kept. Raw SQL writes are not seen; cache TTLs cover
 * those.
 */
export abstract class CacheInvalidationSubscriber implements EntitySubscriberInterface {
  private readonly dirtyRunners = new WeakSet<QueryRunner>();

  protected constructor(
    dataSource: DataSource,
    private readonly entities: ReadonlySet<unknown>,
    private readonly cacheNames: readonly string[],
  ) {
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
      this.invalidate();
    }
  }

  private onWrite(target: unknown, queryRunner?: QueryRunner): void {
    if (!this.entities.has(target)) return;
    this.invalidate();
    if (queryRunner?.isTransactionActive) this.dirtyRunners.add(queryRunner);
  }

  private invalidate(): void {
    for (const name of this.cacheNames) invalidateCache(name);
  }
}
