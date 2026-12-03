import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { GlobalSearchDocument } from '../entities/global-search-document.entity';
import { RecentSearch } from '../entities/recent-search.entity';

@Injectable()
export class SearchDatabaseInitService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SearchDatabaseInitService.name);

  constructor(private readonly dataSource: DataSource) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.enablePgTrgm();
    await this.addSearchVectorColumn();
    await this.createIndexes();
    this.logger.log('Global search database initialized');
  }

  private getTableName(): string {
    const metadata = this.dataSource.getMetadata(GlobalSearchDocument);
    return metadata.schema
      ? `"${metadata.schema}"."${metadata.tableName}"`
      : `"${metadata.tableName}"`;
  }

  private getRecentTableName(): string {
    const metadata = this.dataSource.getMetadata(RecentSearch);
    return metadata.schema
      ? `"${metadata.schema}"."${metadata.tableName}"`
      : `"${metadata.tableName}"`;
  }

  private async enablePgTrgm(): Promise<void> {
    await this.dataSource.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm`);
  }

  private async addSearchVectorColumn(): Promise<void> {
    const tableName = this.getTableName();
    await this.dataSource.query(`
      ALTER TABLE ${tableName}
      ADD COLUMN IF NOT EXISTS search_vector tsvector
    `);
  }

  private async createIndexes(): Promise<void> {
    const tableName = this.getTableName();
    await this.dataSource.query(`
      CREATE INDEX IF NOT EXISTS idx_search_vector
      ON ${tableName} USING GIN(search_vector)
    `);

    await this.dataSource.query(`
      CREATE INDEX IF NOT EXISTS idx_title_trgm
      ON ${tableName} USING GIN(title gin_trgm_ops)
    `);

    await this.dataSource.query(`
      CREATE INDEX IF NOT EXISTS idx_subtitle_trgm
      ON ${tableName} USING GIN(subtitle gin_trgm_ops)
    `);

    await this.dataSource.query(`
      CREATE INDEX IF NOT EXISTS idx_keywords_trgm
      ON ${tableName} USING GIN(keywords gin_trgm_ops)
    `);

    await this.dataSource.query(`
      CREATE INDEX IF NOT EXISTS idx_search_permissions
      ON ${tableName} USING GIN(permissions)
    `);

    await this.dataSource.query(`
      CREATE INDEX IF NOT EXISTS idx_search_tenant_active
      ON ${tableName} (enterprise_id, organization_id, module_key)
      WHERE is_active = true AND is_deleted = false
    `);

    const recentTable = this.getRecentTableName();
    await this.dataSource.query(`
      CREATE INDEX IF NOT EXISTS idx_recent_search_user_created
      ON ${recentTable} (user_id, enterprise_id, created_at DESC)
    `);
  }
}
