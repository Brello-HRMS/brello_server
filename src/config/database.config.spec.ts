import { ConfigService } from '@nestjs/config';
import {
  buildPostgresDataSourceOptions,
  databaseConfigFactory,
} from './database.config';
import { AppDataSource, withSchemaSearchPath } from './data-source';

describe('databaseConfigFactory & AppDataSource', () => {
  it('enables synchronize in dev by default and configures migrations', () => {
    const config = new ConfigService({
      brello: { environment: 'dev' },
      db: {
        postgres: {
          HOST: 'localhost',
          PORT: 5432,
          DB_USER: 'brello',
          DB_PASSWORD: 'secret',
          DB_NAME: 'brello',
          DB_SCHEMA: 'brello_v3',
        },
      },
    });

    const options = buildPostgresDataSourceOptions(config) as any;

    expect(options.synchronize).toBe(true);
    expect(options.migrationsTableName).toBe('typeorm_migrations');
    expect(options.migrationsRun).toBe(false);
    expect(options.migrations).toHaveLength(1);
    expect(options.migrations[0]).toContain('migrations');
    expect(databaseConfigFactory(config)).toMatchObject({
      schema: 'brello_v3',
      synchronize: true,
    });
  });

  it('disables synchronize outside dev and honors SYNCHRONIZE/MIGRATIONS_RUN flags', () => {
    const uatConfig = new ConfigService({
      brello: { environment: 'uat' },
      db: { postgres: { SYNCHRONIZE: true, MIGRATIONS_RUN: true } },
    });
    const uatOptions = buildPostgresDataSourceOptions(uatConfig) as any;
    expect(uatOptions.synchronize).toBe(false);
    expect(uatOptions.migrationsRun).toBe(true);

    const devNoSyncConfig = new ConfigService({
      brello: { environment: 'dev' },
      db: { postgres: { SYNCHRONIZE: false } },
    });
    const devNoSyncOptions = buildPostgresDataSourceOptions(
      devNoSyncConfig,
    ) as any;
    expect(devNoSyncOptions.synchronize).toBe(false);
  });

  it('initializes standalone AppDataSource metadata without connecting', () => {
    expect(AppDataSource.options.type).toBe('postgres');
    expect(AppDataSource.options.migrationsTableName).toBe(
      'typeorm_migrations',
    );
    expect(AppDataSource.options.migrations).toHaveLength(1);
  });

  it('points the migration CLI search_path at the app schema', () => {
    const options = withSchemaSearchPath({
      type: 'postgres',
      schema: 'brello_v3',
      extra: { max: 5 },
    });
    expect(options.extra).toEqual({
      max: 5,
      options: '-c search_path=brello_v3,public',
    });
  });

  it('leaves options alone when no schema is set', () => {
    const base = { type: 'postgres' as const, extra: { max: 5 } };
    expect(withSchemaSearchPath(base)).toBe(base);
  });
});
