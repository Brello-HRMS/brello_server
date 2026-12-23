import { Logger } from '@nestjs/common';

/** What the decorator needs from Redis: an atomic "set if absent" with expiry. */
export interface CronLockClient {
  setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean>;
}

let lockClient: CronLockClient | null = null;
const logger = new Logger('RunOnce');

/** Called once by RedisService at startup. */
export function registerCronLockClient(client: CronLockClient | null): void {
  lockClient = client;
}

/** How long a run's lock key lives; longer than any clock drift between servers. */
const LOCK_TTL_SECONDS = 10 * 60;

/**
 * Makes a scheduled job run on one server instance per scheduled time.
 *
 * Every instance's scheduler still fires, but only the first to claim
 * `cron-lock:<name>:<minute>` in Redis runs the job. The key is per scheduled
 * minute and simply expires, so a quick run on one server never lets a slower
 * server start the same run afterwards. Without Redis (tests, local dev, or an
 * outage) the job runs as before rather than being skipped.
 *
 * Put it directly under @Cron(...).
 */
export function RunOnce(name: string): MethodDecorator {
  return (_target, _key, descriptor: PropertyDescriptor) => {
    const original = descriptor.value as (...args: unknown[]) => unknown;

    const wrapped = async function (this: unknown, ...args: unknown[]) {
      if (lockClient) {
        // Round to the nearest minute: schedules fire at second 0, so servers
        // a few seconds apart still agree on the run they are competing for.
        const minute = Math.round(Date.now() / 60_000);
        let acquired = true;
        try {
          acquired = await lockClient.setIfAbsent(
            `cron-lock:${name}:${minute}`,
            String(process.pid),
            LOCK_TTL_SECONDS,
          );
        } catch (err) {
          logger.warn(
            `Lock check failed for "${name}", running anyway: ${(err as Error).message}`,
          );
        }
        if (!acquired) {
          logger.debug(`"${name}" already ran on another instance`);
          return undefined;
        }
      }
      return original.apply(this, args);
    };

    // Keep metadata (e.g. @Cron's) whichever order the decorators run in.
    for (const key of Reflect.getMetadataKeys(original)) {
      Reflect.defineMetadata(key, Reflect.getMetadata(key, original), wrapped);
    }
    Object.defineProperty(wrapped, 'name', { value: original.name });
    descriptor.value = wrapped;
    return descriptor;
  };
}
