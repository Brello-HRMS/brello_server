import { Module } from '@nestjs/common';
import { RedisModule } from '../redis/redis.module';
import { CacheBusService } from './cache-bus.service';

@Module({
  imports: [RedisModule],
  providers: [CacheBusService],
})
export class CacheBusModule {}
