import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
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
  return new DataSource(buildPostgresDataSourceOptions(configService));
}

/**
 * Standalone TypeORM DataSource used by migration CLI commands
 * (`npm run migration:generate`, `migration:run`, `migration:revert`, `migration:show`).
 */
export const AppDataSource = createAppDataSource();
