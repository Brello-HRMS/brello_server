import 'reflect-metadata';
import { Cron } from '@nestjs/schedule';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';
import { registerCronLockClient, RunOnce } from './run-once.decorator';

class Jobs {
  calls = 0;

  @Cron('0 1 * * *', { name: 'test-job' })
  @RunOnce('Jobs.work')
  async work() {
    this.calls++;
    return 'done';
  }
}

describe('RunOnce', () => {
  afterEach(() => registerCronLockClient(null));

  it('keeps the @Cron schedule on the wrapped method', () => {
    const meta = Reflect.getMetadata(
      SCHEDULE_CRON_OPTIONS,
      Jobs.prototype.work,
    ) as { cronTime: string } | undefined;
    expect(meta?.cronTime).toBe('0 1 * * *');
  });

  it('runs once across instances that fire together', async () => {
    const keys = new Set<string>();
    registerCronLockClient({
      setIfAbsent: async (key) => {
        if (keys.has(key)) return false;
        keys.add(key);
        return true;
      },
    });
    const a = new Jobs();
    const b = new Jobs();
    await Promise.all([a.work(), b.work()]);
    expect(a.calls + b.calls).toBe(1);
  });

  it('runs anyway without Redis or when the lock check fails', async () => {
    const job = new Jobs();
    expect(await job.work()).toBe('done');
    registerCronLockClient({
      setIfAbsent: () => Promise.reject(new Error('down')),
    });
    expect(await job.work()).toBe('done');
    expect(job.calls).toBe(2);
  });
});
