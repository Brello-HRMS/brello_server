import { Module } from '@nestjs/common';
import { RedisModule } from '../../common/redis/redis.module';
import { HealthController } from './health.controller';
import { ClientErrorController } from './client-error.controller';

@Module({
  imports: [RedisModule],
  controllers: [HealthController, ClientErrorController],
})
export class HealthModule {}
