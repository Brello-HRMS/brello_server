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
  PayrollJob,
  PayrollProcessingService,
} from '../services/payroll-processing.service';

/**
 * Runs payroll work that is too slow for a request: processing large runs, and
 * generating payslip PDFs and notifications after a run is locked.
 */
@Injectable()
export class PayrollWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PayrollWorker.name);
  private worker: Worker;

  constructor(
    private readonly processingService: PayrollProcessingService,
    private readonly configService: ConfigService,
  ) {}

  onModuleInit(): void {
    this.worker = new Worker(
      QUEUE_NAMES.PAYROLL,
      async (job: Job<PayrollJob>) => {
        if (job.data.kind === 'process') {
          await this.processingService.runQueuedProcess(job.data);
        } else if (job.data.kind === 'after-lock') {
          await this.processingService.runQueuedAfterLock(job.data);
        }
      },
      {
        connection: {
          host: this.configService.get<string>('redis.host', 'localhost'),
          port: this.configService.get<number>('redis.port', 6379),
          password:
            this.configService.get<string>('redis.password') || undefined,
        },
        concurrency: 2,
        // Large runs can take several minutes; keep the lock alive meanwhile.
        lockDuration: 120_000,
      },
    );
    this.worker.on('error', (err) => {
      this.logger.error(`PayrollWorker error: ${err.message}`);
    });
    this.worker.on('failed', (job, err) => {
      this.logger.error(
        `Payroll job ${job?.name} for run ${job?.data?.runId} failed: ${err.message}`,
      );
    });
    this.logger.log('PayrollWorker started');
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
