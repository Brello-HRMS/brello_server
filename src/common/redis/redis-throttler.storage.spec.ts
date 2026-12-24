import { RedisThrottlerStorage } from './redis-throttler.storage';
import type { RedisService } from './redis.service';

describe('RedisThrottlerStorage', () => {
  it('uses the Redis counters when Redis is ready', async () => {
    const redis = {
      isReady: () => true,
      evalScript: jest.fn().mockResolvedValue([6, 42_000, 60_000]),
    };
    const storage = new RedisThrottlerStorage(redis as unknown as RedisService);
    const rec = await storage.increment('ip-1', 60_000, 5, 60_000, 'default');
    expect(redis.evalScript).toHaveBeenCalledWith(
      expect.any(String),
      ['throttle:default:ip-1:hits', 'throttle:default:ip-1:block'],
      [60_000, 5, 60_000],
    );
    expect(rec).toEqual({
      totalHits: 6,
      timeToExpire: 42,
      isBlocked: true,
      timeToBlockExpire: 60,
    });
  });

  it('falls back to in-memory counting when Redis is down', async () => {
    const redis = { isReady: () => false, evalScript: jest.fn() };
    const storage = new RedisThrottlerStorage(redis as unknown as RedisService);
    let last;
    for (let i = 0; i < 3; i++) {
      last = await storage.increment('ip-2', 60_000, 2, 60_000, 'default');
    }
    expect(redis.evalScript).not.toHaveBeenCalled();
    expect(last).toMatchObject({ totalHits: 3, isBlocked: true });
  });

  it('falls back when the Redis call fails', async () => {
    const redis = {
      isReady: () => true,
      evalScript: jest.fn().mockRejectedValue(new Error('boom')),
    };
    const storage = new RedisThrottlerStorage(redis as unknown as RedisService);
    const rec = await storage.increment('ip-3', 60_000, 5, 60_000, 'default');
    expect(rec.totalHits).toBe(1);
  });
});
