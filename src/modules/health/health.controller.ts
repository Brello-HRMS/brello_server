import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RedisService } from '../../common/redis/redis.service';

export interface HealthStatus {
  status: 'ok' | 'degraded';
  database: 'up' | 'down';
  redis: 'up' | 'down';
  uptimeSeconds: number;
}

/**
 * GET /health: for load balancers, Docker and uptime monitors. No sign-in.
 * 503 when the database is unreachable (the API can't serve anything).
 * Redis being down only degrades queues, caches and rate limits: 200
 * with status "degraded".
 */
@Controller('health')
export class HealthController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly redis: RedisService,
  ) {}

  @Get()
  async check(): Promise<HealthStatus> {
    const database = await this.pingDatabase();
    const redis = this.redis.isReady() ? 'up' : 'down';
    const result: HealthStatus = {
      status: database === 'up' && redis === 'up' ? 'ok' : 'degraded',
      database,
      redis,
      uptimeSeconds: Math.round(process.uptime()),
    };
    if (database === 'down') throw new ServiceUnavailableException(result);
    return result;
  }

  private async pingDatabase(): Promise<'up' | 'down'> {
    try {
      await Promise.race([
        this.dataSource.query('SELECT 1'),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('timeout')), 3000),
        ),
      ]);
      return 'up';
    } catch {
      return 'down';
    }
  }
}
