import { ServiceUnavailableException } from '@nestjs/common';
import { HealthController } from './health.controller';

describe('HealthController', () => {
  const build = (dbOk: boolean, redisOk: boolean) =>
    new HealthController(
      {
        query: jest.fn(() =>
          dbOk
            ? Promise.resolve([{ '?column?': 1 }])
            : Promise.reject(new Error('down')),
        ),
      } as any,
      { isReady: () => redisOk } as any,
    );

  it('reports ok when the database and Redis are up', async () => {
    await expect(build(true, true).check()).resolves.toMatchObject({
      status: 'ok',
      database: 'up',
      redis: 'up',
    });
  });

  it('stays up but degraded when only Redis is down', async () => {
    await expect(build(true, false).check()).resolves.toMatchObject({
      status: 'degraded',
      redis: 'down',
    });
  });

  it('answers 503 when the database is down', async () => {
    await expect(build(false, true).check()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
