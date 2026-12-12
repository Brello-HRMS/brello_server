import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { GlobalSearchDocument } from '../entities/global-search-document.entity';

export interface UpsertSearchDocumentInput {
  enterprise_id: string;
  organization_id?: string;
  entity_id: string;
  entity_type: string;
  module_key: string;
  title: string;
  subtitle?: string;
  keywords?: string;
  route: string;
  permissions?: string[];
  is_active?: boolean;
  metadata?: Record<string, unknown>;
}

export interface SearchResult {
  id: string;
  entity_id: string;
  entity_type: string;
  module_key: string;
  title: string;
  subtitle: string;
  route: string;
  permissions: string[];
  metadata: Record<string, unknown>;
}

export function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, '\\$&');
}

export function buildPrefixTsQuery(rawQuery: string): string | null {
  const tokens = rawQuery
    .trim()
    .split(/\s+/)
    .slice(0, 10)
    .map((token) => token.replace(/[&|!:*()'\\<>";]/g, '').trim())
    .filter((token) => token.length > 0);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `${t}:*`).join(' & ');
}

@Injectable()
export class GlobalSearchDocumentRepository {
  constructor(private readonly dataSource: DataSource) {}

  private getTableName(): string {
    const metadata = this.dataSource.getMetadata(GlobalSearchDocument);
    return metadata.schema
      ? `"${metadata.schema}"."${metadata.tableName}"`
      : `"${metadata.tableName}"`;
  }

  async upsert(input: UpsertSearchDocumentInput): Promise<void> {
    if (
      !input.enterprise_id?.trim() ||
      !input.entity_id?.trim() ||
      !input.entity_type?.trim() ||
      !input.title?.trim()
    ) {
      return;
    }

    const tableName = this.getTableName();
    await this.dataSource.query(
      `
      INSERT INTO ${tableName}
        (enterprise_id, organization_id, entity_id, entity_type, module_key,
         title, subtitle, keywords, route, permissions, is_active, is_deleted, metadata, search_vector)
      VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, false, $12,
        to_tsvector(
          'simple',
          coalesce($6, '') || ' ' || coalesce($7, '') || ' ' || coalesce($8, '')
        )
      )
      ON CONFLICT (enterprise_id, entity_id, entity_type)
      DO UPDATE SET
        organization_id = EXCLUDED.organization_id,
        module_key      = EXCLUDED.module_key,
        title           = EXCLUDED.title,
        subtitle        = EXCLUDED.subtitle,
        keywords        = EXCLUDED.keywords,
        route           = EXCLUDED.route,
        permissions     = EXCLUDED.permissions,
        is_active       = EXCLUDED.is_active,
        is_deleted      = false,
        metadata        = EXCLUDED.metadata,
        search_vector   = EXCLUDED.search_vector,
        updated_at      = NOW()
      `,
      [
        input.enterprise_id,
        input.organization_id?.trim() || null,
        input.entity_id,
        input.entity_type,
        input.module_key,
        input.title.trim(),
        input.subtitle ?? null,
        input.keywords ?? null,
        input.route,
        input.permissions ?? [],
        input.is_active ?? true,
        input.metadata ? JSON.stringify(input.metadata) : null,
      ],
    );
  }

  async softDelete(
    enterpriseId: string,
    entityId: string,
    entityType: string,
  ): Promise<void> {
    if (!enterpriseId?.trim() || !entityId?.trim() || !entityType?.trim()) {
      return;
    }
    const tableName = this.getTableName();
    await this.dataSource.query(
      `
      UPDATE ${tableName}
      SET is_deleted = true, is_active = false, updated_at = NOW()
      WHERE enterprise_id = $1
        AND entity_id = $2
        AND entity_type = $3
      `,
      [enterpriseId, entityId, entityType],
    );
  }

  async search(
    enterpriseId: string,
    organizationId: string | null,
    query: string,
    userPermissions: string[],
    limit = 12,
    options?: { isPlatformAdmin?: boolean; moduleKey?: string },
  ): Promise<SearchResult[]> {
    const trimmedQuery = query?.trim();
    if (!enterpriseId?.trim() || !trimmedQuery) {
      return [];
    }

    const tableName = this.getTableName();
    const prefixTsQuery = buildPrefixTsQuery(trimmedQuery);
    const escapedLike = escapeLikePattern(trimmedQuery);
    const safeLimit = Math.min(Math.max(1, Number(limit) || 12), 30);
    const isPlatformAdmin = Boolean(options?.isPlatformAdmin);
    const moduleKey = options?.moduleKey?.trim() || null;
    const safeOrganizationId = organizationId?.trim() || null;
    const safePermissions = Array.isArray(userPermissions)
      ? userPermissions
      : [];

    return this.dataSource.query<SearchResult[]>(
      `
      SELECT
        id,
        entity_id,
        entity_type,
        module_key,
        title,
        subtitle,
        route,
        permissions,
        metadata,
        CASE
          WHEN LOWER(title) = LOWER($3)                                    THEN 5
          WHEN LOWER(title) LIKE LOWER($9) || '%' ESCAPE '\\'              THEN 4
          WHEN LOWER(title) LIKE '%' || LOWER($9) || '%' ESCAPE '\\'       THEN 3
          WHEN LOWER(coalesce(subtitle, '')) LIKE '%' || LOWER($9) || '%' ESCAPE '\\'
            OR LOWER(coalesce(keywords, '')) LIKE '%' || LOWER($9) || '%' ESCAPE '\\' THEN 2
          ELSE 1
        END AS match_rank,
        GREATEST(
          ts_rank(search_vector, plainto_tsquery('simple', $3)),
          CASE WHEN $6::text IS NOT NULL THEN ts_rank(search_vector, to_tsquery('simple', $6)) ELSE 0 END
        ) AS ts_rank_score,
        GREATEST(
          similarity(title, $3),
          similarity(coalesce(subtitle, ''), $3) * 0.7
        ) AS trgm_score
      FROM ${tableName}
      WHERE enterprise_id = $1
        AND ($2::uuid IS NULL OR organization_id = $2 OR organization_id IS NULL)
        AND is_active   = true
        AND is_deleted  = false
        AND ($8::varchar IS NULL OR module_key = $8)
        AND (
          ($6::text IS NOT NULL AND search_vector @@ to_tsquery('simple', $6))
          OR search_vector @@ plainto_tsquery('simple', $3)
          OR title ILIKE '%' || $9 || '%' ESCAPE '\\'
          OR subtitle ILIKE '%' || $9 || '%' ESCAPE '\\'
          OR keywords ILIKE '%' || $9 || '%' ESCAPE '\\'
          OR similarity(title, $3) > 0.2
        )
        AND (
          $7::boolean = true
          OR cardinality(permissions) = 0
          OR permissions IS NULL
          OR permissions && $5::varchar[]
        )
      ORDER BY match_rank DESC, ts_rank_score DESC, trgm_score DESC, updated_at DESC
      LIMIT $4
      `,
      [
        enterpriseId,
        safeOrganizationId,
        trimmedQuery,
        safeLimit,
        safePermissions,
        prefixTsQuery,
        isPlatformAdmin,
        moduleKey,
        escapedLike,
      ],
    );
  }
}
