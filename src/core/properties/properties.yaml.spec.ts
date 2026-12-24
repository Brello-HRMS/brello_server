import { applyEnvOverrides } from './properties.yaml';

describe('applyEnvOverrides', () => {
  it('sets nested settings from CONFIG__ variables, matching key case', () => {
    const config: Record<string, any> = {
      smtp: { host: 'mail', password: 'from-yaml' },
      db: { postgres: { DB_PASSWORD: 'x' } },
    };
    applyEnvOverrides(config, {
      CONFIG__smtp__password: 'from-env',
      CONFIG__DB__POSTGRES__db_password: 'db-env',
      CONFIG__billing__RAZORPAY_KEY_SECRET: 'new',
      UNRELATED: 'ignored',
    });
    expect(config.smtp).toEqual({ host: 'mail', password: 'from-env' });
    expect(config.db.postgres.DB_PASSWORD).toBe('db-env');
    expect(config.billing.RAZORPAY_KEY_SECRET).toBe('new');
    expect(config.UNRELATED).toBeUndefined();
  });
});
