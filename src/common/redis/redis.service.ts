import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { registerCronLockClient } from '../cron/run-once.decorator';

@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private readonly publisher: Redis;

  constructor(private readonly configService: ConfigService) {
    this.publisher = this.createClient('publisher');
    // Lets @RunOnce scheduled jobs claim each run across server instances
    registerCronLockClient(this);
  }

  private createClient(label: string): Redis {
    const host = this.configService.get<string>('redis.host', 'localhost');
    const port = this.configService.get<number>('redis.port', 6379);
    const password = this.configService.get<string>('redis.password');

    const client = new Redis({
      host,
      port,
      ...(password ? { password } : {}),
      lazyConnect: false,
    });

    client.on('connect', () => this.logger.log(`Redis ${label} connected`));
    client.on('error', (err) =>
      this.logger.error(`Redis ${label} error: ${err.message}`),
    );

    return client;
  }

  async publish(channel: string, message: string): Promise<void> {
    await this.publisher.publish(channel, message);
  }

  async setJson(
    key: string,
    value: unknown,
    ttlSeconds: number,
  ): Promise<void> {
    await this.publisher.set(key, JSON.stringify(value), 'EX', ttlSeconds);
  }

  async getJson<T>(key: string): Promise<T | null> {
    const raw = await this.publisher.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  /** Atomically sets the key only if it does not exist; true when it was set. */
  async setIfAbsent(
    key: string,
    value: string,
    ttlSeconds: number,
  ): Promise<boolean> {
    // Don't queue behind a reconnect: a scheduled job should not hang on Redis
    if (this.publisher.status !== 'ready') {
      throw new Error(`Redis not ready (${this.publisher.status})`);
    }
    const res = await this.publisher.set(key, value, 'EX', ttlSeconds, 'NX');
    return res === 'OK';
  }

  /** True when the connection is up and commands run immediately. */
  isReady(): boolean {
    return this.publisher.status === 'ready';
  }

  /** Runs a Lua script atomically on the server. */
  async evalScript(
    script: string,
    keys: string[],
    args: Array<string | number>,
  ): Promise<unknown> {
    return this.publisher.eval(script, keys.length, ...keys, ...args);
  }

  async del(key: string): Promise<void> {
    await this.publisher.del(key);
  }

  createSubscriber(): Redis {
    return this.createClient('subscriber');
  }

  async onModuleDestroy(): Promise<void> {
    registerCronLockClient(null);
    await this.publisher.quit();
  }
}
