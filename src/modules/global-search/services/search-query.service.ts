import { BadRequestException, Injectable } from '@nestjs/common';

import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { SEARCHABLE_MODULES } from '../config/searchable-modules';
import {
  GlobalSearchDocumentRepository,
  SearchResult,
} from '../repositories/global-search-document.repository';
import { RecentSearchRepository } from '../repositories/recent-search.repository';
import type { RecentSearch } from '../entities/recent-search.entity';
import { PermissionResolverService } from '../../rbac/services/permission-resolver.service';
import { SaveRecentSearchDto } from '../dto';

export interface ModuleInfo {
  label: string;
  route: string;
  module_key?: string;
}

export interface SearchResponse {
  modules: ModuleInfo[];
  results: SearchResult[];
}

export interface SearchOptions {
  module?: string;
  limit?: number;
}

interface CachedPermissions {
  codes: string[];
  modules: { name?: string; code: string; path?: string }[];
  expiresAt: number;
}

const PERMISSION_CACHE_TTL_MS = 30_000;
const PERMISSION_CACHE_MAX_SIZE = 500;

@Injectable()
export class SearchQueryService {
  private readonly permissionCache = new Map<string, CachedPermissions>();

  constructor(
    private readonly searchDocumentRepository: GlobalSearchDocumentRepository,
    private readonly recentSearchRepository: RecentSearchRepository,
    private readonly permissionResolverService: PermissionResolverService,
  ) {}

  async search(
    query: string,
    user: LoggedInUser,
    options?: SearchOptions,
  ): Promise<SearchResponse> {
    if (!user?.enterpriseId?.trim()) {
      return { modules: [], results: [] };
    }

    const trimmed = (query ?? '').trim().slice(0, 200);
    if (!trimmed) {
      return { modules: [], results: [] };
    }

    const resolved = await this.getCachedPermissions(user);
    const userPermissions = resolved.codes;
    const moduleKey = options?.module?.trim() || undefined;

    const results =
      moduleKey || options?.limit || user.isPlatformAdmin
        ? await this.searchDocumentRepository.search(
            user.enterpriseId,
            user.organizationId,
            trimmed,
            userPermissions,
            options?.limit ?? 12,
            {
              isPlatformAdmin: user.isPlatformAdmin,
              moduleKey,
            },
          )
        : await this.searchDocumentRepository.search(
            user.enterpriseId,
            user.organizationId,
            trimmed,
            userPermissions,
          );

    return {
      modules: this.extractMatchingModules(
        results,
        trimmed,
        resolved.modules,
        userPermissions,
        Boolean(user.isPlatformAdmin),
      ),
      results,
    };
  }

  async getRecentSearches(user: LoggedInUser): Promise<RecentSearch[]> {
    if (!user?.userId?.trim() || !user?.enterpriseId?.trim()) {
      return [];
    }
    return this.recentSearchRepository.findByUser(
      user.userId,
      user.enterpriseId,
    );
  }

  async saveRecentSearch(
    dto: SaveRecentSearchDto,
    user: LoggedInUser,
  ): Promise<void> {
    if (!user?.userId?.trim() || !user?.enterpriseId?.trim()) {
      throw new BadRequestException('Invalid user or enterprise context');
    }

    const cleanQuery = dto.query?.trim().slice(0, 200) || undefined;
    const cleanEntityId = dto.entity_id?.trim().slice(0, 128) || undefined;
    const cleanEntityType = dto.entity_type?.trim().slice(0, 64) || undefined;
    const cleanTitle = dto.title?.trim().slice(0, 255) || undefined;
    const cleanRoute = dto.route?.trim().slice(0, 500) || undefined;

    if (!cleanQuery && !cleanEntityId) {
      throw new BadRequestException('Either query or entity_id is required');
    }

    if (cleanRoute && (!/^\/(?!\/)/.test(cleanRoute) || /[\r\n\0]/.test(cleanRoute))) {
      throw new BadRequestException('Invalid search route');
    }

    await this.recentSearchRepository.save({
      enterprise_id: user.enterpriseId,
      organization_id: user.organizationId,
      user_id: user.userId,
      query: cleanQuery,
      entity_id: cleanEntityId,
      entity_type: cleanEntityType,
      title: cleanTitle,
      route: cleanRoute,
    });
  }

  async deleteRecentSearch(id: string, user: LoggedInUser): Promise<void> {
    if (!user?.userId?.trim() || !user?.enterpriseId?.trim()) {
      throw new BadRequestException('Invalid user or enterprise context');
    }
    await this.recentSearchRepository.deleteById(
      id,
      user.userId,
      user.enterpriseId,
    );
  }

  async clearRecentSearches(user: LoggedInUser): Promise<void> {
    if (!user?.userId?.trim() || !user?.enterpriseId?.trim()) {
      throw new BadRequestException('Invalid user or enterprise context');
    }
    await this.recentSearchRepository.clearAll(user.userId, user.enterpriseId);
  }

  invalidateUserPermissions(userId: string): void {
    const prefix = `${userId}:`;
    for (const key of this.permissionCache.keys()) {
      if (key.startsWith(prefix)) {
        this.permissionCache.delete(key);
      }
    }
  }

  clearPermissionCache(): void {
    this.permissionCache.clear();
  }

  private async getCachedPermissions(
    user: LoggedInUser,
  ): Promise<CachedPermissions> {
    if (user.isPlatformAdmin) {
      return { codes: [], modules: [], expiresAt: Number.MAX_SAFE_INTEGER };
    }

    const cacheKey = `${user.userId}:${user.organizationId ?? ''}:${user.appId ?? ''}`;
    const now = Date.now();
    const cached = this.permissionCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached;
    }

    const resolved = await this.permissionResolverService.resolve(user);
    const entry: CachedPermissions = {
      codes: resolved.modules.map((m) => m.code),
      modules: resolved.modules.map((m) => ({
        name: m.name,
        code: m.code,
        path: m.path,
      })),
      expiresAt: now + PERMISSION_CACHE_TTL_MS,
    };

    if (this.permissionCache.size >= PERMISSION_CACHE_MAX_SIZE) {
      const oldestKey = this.permissionCache.keys().next().value;
      if (oldestKey) this.permissionCache.delete(oldestKey);
    }
    this.permissionCache.set(cacheKey, entry);
    return entry;
  }

  private extractMatchingModules(
    results: SearchResult[],
    query: string,
    resolvedModules: { name?: string; code: string; path?: string }[],
    userPermissions: string[],
    isPlatformAdmin: boolean,
  ): ModuleInfo[] {
    const seenKeys = new Set<string>();
    const seenRoutes = new Set<string>();
    const modules: ModuleInfo[] = [];

    for (const result of results) {
      if (seenKeys.has(result.module_key)) continue;

      const config = SEARCHABLE_MODULES.find(
        (m) => m.module_key === result.module_key,
      );
      if (config) {
        modules.push({ label: config.label, route: config.route });
        seenKeys.add(result.module_key);
        seenRoutes.add(config.route);
      }

      if (modules.length >= 5) return modules;
    }

    // Also include quick-jump navigable modules whose name/label matches query (>= 2 chars)
    const lowerQuery = query.toLowerCase();
    if (lowerQuery.length < 2) return modules;

    const permissionSet = new Set(userPermissions);
    for (const config of SEARCHABLE_MODULES) {
      if (seenKeys.has(config.module_key) || seenRoutes.has(config.route)) continue;
      if (!isPlatformAdmin && !permissionSet.has(config.permission)) continue;
      if (config.label.toLowerCase().includes(lowerQuery)) {
        modules.push({ label: config.label, route: config.route });
        seenKeys.add(config.module_key);
        seenRoutes.add(config.route);
      }
      if (modules.length >= 5) return modules;
    }

    for (const mod of resolvedModules) {
      if (!mod.name || !mod.path) continue;
      const normalizedPath = mod.path.replace(/^\/admin(?=\/)/, '');
      if (seenRoutes.has(normalizedPath)) continue;
      if (mod.name.toLowerCase().includes(lowerQuery)) {
        modules.push({ label: mod.name, route: normalizedPath });
        seenRoutes.add(normalizedPath);
      }
      if (modules.length >= 5) break;
    }

    return modules;
  }
}
