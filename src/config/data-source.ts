import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';
import loadProperties from '../core/properties/properties.yaml';
import { buildPostgresDataSourceOptions } from './database.config';

export function createAppDataSource(): DataSource {
  let properties: Record<string, unknown> = {};
  try {
    properties = loadProperties() ?? {};
  } catch (error) {
    if (process.env.NODE_ENV !== 'test') {
      throw error;
    }
  }

  const configService = new ConfigService(properties);
  const options = buildPostgresDataSourceOptions(
    configService,
  ) as PostgresConnectionOptions;
  return new DataSource(withSchemaSearchPath(options));
}

/**
 * Migrations use unqualified table names. Without this the server's default
 * search_path ("$user", public) sends them to `public` instead of the app's
 * schema (e.g. brello_v3 on uat), so they fail or silently do nothing.
 * Only the migration CLI uses this DataSource, so the app itself is unchanged.
 */
export function withSchemaSearchPath(
  options: PostgresConnectionOptions,
): PostgresConnectionOptions {
  if (!options.schema) return options;
  return {
    ...options,
    extra: {
      ...options.extra,
      options: `-c search_path=${options.schema},public`,
    },
  };
}

/**
 * Standalone TypeORM DataSource used by migration CLI commands
 * (`npm run migration:generate`, `migration:run`, `migration:revert`, `migration:show`).
 */
export const AppDataSource = createAppDataSource();
