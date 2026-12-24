import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import type Redis from 'ioredis';
import { RedisService } from '../redis/redis.service';
import {
  CACHE_BUS_ORIGIN,
  applyRemoteInvalidation,
  registerCacheBusPublisher,
} from './cache-bus';

const CHANNEL = 'brello:cache-invalidate';

/**
 * Carries cache invalidations between server processes over Redis pub/sub,
 * so a role or rule change made on one worker clears the caches on all of
 * them. If Redis is down, each process still clears its own cache and the
 * others catch up within their cache TTL.
 */
@Injectable()
export class CacheBusService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CacheBusService.name);
  private subscriber: Redis | null = null;

  constructor(private readonly redis: RedisService) {}

  onModuleInit(): void {
    try {
      this.subscriber = this.redis.createSubscriber();
      this.subscriber.subscribe(CHANNEL).catch((err: Error) => {
        this.logger.warn(`Cache bus subscribe failed: ${err.message}`);
      });
      this.subscriber.on('message', (channel: string, raw: string) => {
        if (channel !== CHANNEL) return;
        try {
          const msg = JSON.parse(raw) as { origin?: string; names?: string[] };
          if (msg.origin === CACHE_BUS_ORIGIN || !Array.isArray(msg.names)) {
            return;
          }
          applyRemoteInvalidation(msg.names);
        } catch {
          // Ignore malformed messages.
        }
      });
    } catch (err) {
      this.logger.warn(
        `Cache bus disabled, caches clear per process only: ${(err as Error).message}`,
      );
      return;
    }

    registerCacheBusPublisher((names) => {
      // Don't queue messages while Redis is unreachable; TTLs cover the gap.
      if (!this.redis.isReady()) return;
      this.redis
        .publish(CHANNEL, JSON.stringify({ origin: CACHE_BUS_ORIGIN, names }))
        .catch(() => undefined);
    });
  }

  async onModuleDestroy(): Promise<void> {
    registerCacheBusPublisher(null);
    if (this.subscriber) {
      await this.subscriber.quit().catch(() => undefined);
      this.subscriber = null;
    }
  }
}
