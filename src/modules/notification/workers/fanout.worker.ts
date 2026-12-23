import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job, Worker } from 'bullmq';

import { QUEUE_NAMES } from '../../queue/queue.constants';
import {
  NotificationFanoutJob,
  NotificationService,
} from '../services/notification.service';

/**
 * Expands one "notify the org's admins" job into per-person, per-channel jobs
 * in the background, so the request that triggered it returns straight away.
 */
@Injectable()
export class FanoutWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FanoutWorker.name);
  private worker: Worker;

  constructor(
    private readonly notificationService: NotificationService,
    private readonly configService: ConfigService,
  ) {}

  onModuleInit(): void {
    this.worker = new Worker(
      QUEUE_NAMES.FANOUT,
      async (job: Job<NotificationFanoutJob>) => {
        await this.notificationService.runFanout(job.data);
      },
      {
        connection: {
          host: this.configService.get<string>('redis.host', 'localhost'),
          port: this.configService.get<number>('redis.port', 6379),
          password:
            this.configService.get<string>('redis.password') || undefined,
        },
        concurrency: 5,
      },
    );
    this.worker.on('error', (err) => {
      this.logger.error(`FanoutWorker error: ${err.message}`);
    });
    this.worker.on('failed', (job, err) => {
      this.logger.warn(`Fan-out job ${job?.id} failed: ${err.message}`);
    });
    this.logger.log('FanoutWorker started');
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
