import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

import { RecentSearch } from '../entities/recent-search.entity';

export interface SaveRecentSearchInput {
  enterprise_id: string;
  organization_id?: string;
  user_id: string;
  query?: string;
  entity_id?: string;
  entity_type?: string;
  title?: string;
  route?: string;
}

@Injectable()
export class RecentSearchRepository {
  private readonly MAX_PER_USER = 10;

  constructor(private readonly dataSource: DataSource) {}

  private getTableName(): string {
    const metadata = this.dataSource.getMetadata(RecentSearch);
    return metadata.schema
      ? `"${metadata.schema}"."${metadata.tableName}"`
      : `"${metadata.tableName}"`;
  }

  async save(input: SaveRecentSearchInput): Promise<void> {
    if (!input.user_id?.trim() || !input.enterprise_id?.trim()) {
      return;
    }
    const tableName = this.getTableName();

    // Deduplicate identical recent item/query so history stays crisp.
    if (input.entity_id && input.entity_type) {
      await this.dataSource.query(
        `
        DELETE FROM ${tableName}
        WHERE user_id = $1
          AND enterprise_id = $2
          AND entity_id = $3
          AND entity_type = $4
        `,
        [
          input.user_id,
          input.enterprise_id,
          input.entity_id,
          input.entity_type,
        ],
      );
    } else if (input.query) {
      await this.dataSource.query(
        `
        DELETE FROM ${tableName}
        WHERE user_id = $1
          AND enterprise_id = $2
          AND entity_id IS NULL
          AND LOWER(coalesce(query, '')) = LOWER($3)
        `,
        [input.user_id, input.enterprise_id, input.query],
      );
    }

    await this.dataSource.query(
      `
      INSERT INTO ${tableName}
        (enterprise_id, organization_id, user_id, query, entity_id, entity_type, title, route)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      `,
      [
        input.enterprise_id,
        input.organization_id?.trim() || null,
        input.user_id,
        input.query ?? null,
        input.entity_id ?? null,
        input.entity_type ?? null,
        input.title ?? null,
        input.route ?? null,
      ],
    );

    await this.dataSource.query(
      `
      DELETE FROM ${tableName}
      WHERE user_id = $1
        AND enterprise_id = $2
        AND id NOT IN (
          SELECT id FROM ${tableName}
          WHERE user_id = $1 AND enterprise_id = $2
          ORDER BY created_at DESC
          LIMIT $3
        )
      `,
      [input.user_id, input.enterprise_id, this.MAX_PER_USER],
    );
  }

  /** Deletes one of the user's recent searches; false when none matched. */
  async deleteById(
    id: string,
    userId: string,
    enterpriseId: string,
  ): Promise<boolean> {
    if (!id?.trim() || !userId?.trim() || !enterpriseId?.trim()) {
      return false;
    }
    const tableName = this.getTableName();
    const result: unknown = await this.dataSource.query(
      `
      DELETE FROM ${tableName}
      WHERE id = $1 AND user_id = $2 AND enterprise_id = $3
      RETURNING id
      `,
      [id, userId, enterpriseId],
    );
    // Postgres DELETE results come back as [rows, rowCount].
    if (Array.isArray(result) && Array.isArray(result[0])) {
      return result[0].length > 0;
    }
    return Array.isArray(result) && result.length > 0;
  }

  async clearAll(userId: string, enterpriseId: string): Promise<void> {
    if (!userId?.trim() || !enterpriseId?.trim()) {
      return;
    }
    const tableName = this.getTableName();
    await this.dataSource.query(
      `
      DELETE FROM ${tableName}
      WHERE user_id = $1 AND enterprise_id = $2
      `,
      [userId, enterpriseId],
    );
  }

  async findByUser(
    userId: string,
    enterpriseId: string,
    limit = 10,
  ): Promise<RecentSearch[]> {
    if (!userId?.trim() || !enterpriseId?.trim()) {
      return [];
    }
    const safeLimit = Math.min(Math.max(1, Number(limit) || 10), 50);
    const tableName = this.getTableName();
    return this.dataSource.query<RecentSearch[]>(
      `
      SELECT id, query, entity_id, entity_type, title, route, created_at
      FROM ${tableName}
      WHERE user_id = $1 AND enterprise_id = $2
      ORDER BY created_at DESC
      LIMIT $3
      `,
      [userId, enterpriseId, safeLimit],
    );
  }
}
