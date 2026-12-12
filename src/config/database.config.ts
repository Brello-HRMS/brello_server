import { ConfigService } from '@nestjs/config';
import { TypeOrmModuleOptions } from '@nestjs/typeorm';
import { DataSourceOptions } from 'typeorm';
import * as fs from 'fs';

/**
 * Database Configuration Factory
 *
 * Creates TypeORM configuration from YAML properties (via ConfigService).
 * All DB values are read from `db.postgres.*` keys in dev.properties.yaml.
 *
 * Design Pattern: Factory Pattern
 * - Creates configuration object based on properties
 *
 * Features:
 * - Automatic entity discovery
 * - SSL support for cloud-hosted databases
 * - Synchronization in development (disabled in production)
 * - Logging for debugging
 */
export const buildPostgresDataSourceOptions = (
  config: ConfigService,
): DataSourceOptions => {
  const sslCaPath = config.get<string>('db.postgres.DB_SSL_CA');
  const isDev = config.get<string>('brello.environment') === 'dev';

  return {
    type: 'postgres',
    host: config.get<string>('db.postgres.HOST', 'localhost'),
    port: config.get<number>('db.postgres.PORT', 5432),
    username: config.get<string>('db.postgres.DB_USER', 'postgres'),
    password: config.get<string>('db.postgres.DB_PASSWORD'),
    database: config.get<string>('db.postgres.DB_NAME', 'brello'),
    entities: [__dirname + '/../**/*.entity{.ts,.js}'],
    migrations: [__dirname + '/../migrations/*{.ts,.js}'],
    migrationsTableName: 'typeorm_migrations',
    migrationsRun: config.get<boolean>('db.postgres.MIGRATIONS_RUN', false),
    schema: config.get<string>('db.postgres.DB_SCHEMA', 'brello'),

    // Auto-sync schema in development only (can also be disabled via db.postgres.SYNCHRONIZE: false)
    // WARNING: Never use synchronize: true in production
    synchronize:
      isDev && config.get<boolean>('db.postgres.SYNCHRONIZE', true) !== false,

    // Enable logging in development for debugging (only errors, warnings, and schema changes)
    logging: isDev ? ['error', 'warn', 'schema', 'migration'] : false,

    // SSL configuration for cloud-hosted databases (e.g., Aiven)
    ...(sslCaPath && {
      ssl: {
        ca: fs.readFileSync(sslCaPath).toString(),
      },
    }),

    // Connection pool settings. Kept small so a shared/managed Postgres with a
    // low max_connections isn't exhausted (esp. when multiple instances run).
    extra: {
      max: 5, // Maximum number of connections held by this instance
      min: 0, // Allow the pool to drain to zero when idle
      idleTimeoutMillis: 10000, // Release idle connections back to the DB after 10s
      connectionTimeoutMillis: 10000, // Fail fast (10s) instead of hanging if the pool is exhausted
    },
  };
};

export const databaseConfigFactory = (
  config: ConfigService,
): TypeOrmModuleOptions => buildPostgresDataSourceOptions(config);
