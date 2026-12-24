import { Logger } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface';
import { RedisService } from './redis.service';

/**
 * Counts hits in a fixed window and blocks for `blockDuration` once the
 * limit is passed. KEYS[1] = hit counter, KEYS[2] = block marker.
 * ARGV = ttl ms, limit, block ms. Returns {hits, ttl ms left, block ms left}.
 */
const INCREMENT_SCRIPT = `
local blocked = redis.call('PTTL', KEYS[2])
if blocked > 0 then
  local hits = tonumber(redis.call('GET', KEYS[1]) or '0')
  return {hits, redis.call('PTTL', KEYS[1]), blocked}
end
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
if hits > tonumber(ARGV[2]) and tonumber(ARGV[3]) > 0 then
  redis.call('SET', KEYS[2], '1', 'PX', ARGV[3])
  blocked = tonumber(ARGV[3])
else
  blocked = 0
end
return {hits, ttl, blocked}
`;

/**
 * Rate-limit storage shared by every server process through Redis, so limits
 * such as "5 sign-in codes a minute per IP" hold when the API runs as several
 * workers. Falls back to the in-memory storage (per process) whenever Redis
 * is not reachable, so requests never fail because of Redis.
 */
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private readonly memory = new ThrottlerStorageService();

  constructor(private readonly redis: RedisService) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    if (this.redis.isReady()) {
      try {
        const base = `throttle:${throttlerName}:${key}`;
        const [hits, ttlLeft, blockLeft] = (await this.redis.evalScript(
          INCREMENT_SCRIPT,
          [`${base}:hits`, `${base}:block`],
          [ttl, limit, blockDuration],
        )) as [number, number, number];
        return {
          totalHits: Number(hits),
          timeToExpire: Math.max(0, Math.ceil(Number(ttlLeft) / 1000)),
          isBlocked: Number(blockLeft) > 0,
          timeToBlockExpire: Math.max(0, Math.ceil(Number(blockLeft) / 1000)),
        };
      } catch (err) {
        this.logger.warn(
          `Redis rate limit failed, using in-memory: ${(err as Error).message}`,
        );
      }
    }
    return this.memory.increment(key, ttl, limit, blockDuration, throttlerName);
  }
}
