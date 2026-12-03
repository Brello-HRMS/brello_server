import { SearchQueryService } from './search-query.service';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { GlobalSearchDocumentRepository } from '../repositories/global-search-document.repository';
import { RecentSearchRepository } from '../repositories/recent-search.repository';
import { PermissionResolverService } from '../../rbac/services/permission-resolver.service';

const user: LoggedInUser = {
  userId: 'user-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('SearchQueryService', () => {
  let searchDocumentRepository: {
    search: jest.Mock;
  };
  let recentSearchRepository: {
    findByUser: jest.Mock;
    save: jest.Mock;
  };
  let permissionResolverService: {
    resolve: jest.Mock;
  };
  let service: SearchQueryService;

  beforeEach(() => {
    searchDocumentRepository = {
      search: jest.fn().mockResolvedValue([]),
    };
    recentSearchRepository = {
      findByUser: jest.fn().mockResolvedValue([]),
      save: jest.fn().mockResolvedValue(undefined),
    };
    permissionResolverService = {
      resolve: jest.fn().mockResolvedValue({
        modules: [{ code: 'EMP_DIRECTORY' }, { code: 'ORG_DEPARTMENTS' }],
      }),
    };

    service = new SearchQueryService(
      searchDocumentRepository as unknown as GlobalSearchDocumentRepository,
      recentSearchRepository as unknown as RecentSearchRepository,
      permissionResolverService as unknown as PermissionResolverService,
    );
  });

  describe('search', () => {
    it('returns empty modules and results for blank or whitespace queries without hitting dependencies', async () => {
      await expect(service.search('', user)).resolves.toEqual({
        modules: [],
        results: [],
      });
      await expect(service.search('   \t\n ', user)).resolves.toEqual({
        modules: [],
        results: [],
      });

      expect(permissionResolverService.resolve).not.toHaveBeenCalled();
      expect(searchDocumentRepository.search).not.toHaveBeenCalled();
    });

    it('resolves user permissions, trims query, searches documents, and extracts unique modules', async () => {
      const results = [
        { entity_id: 'e-1', module_key: 'employees', title: 'Alice' },
        { entity_id: 'e-2', module_key: 'employees', title: 'Bob' },
        { entity_id: 'd-1', module_key: 'departments', title: 'Engineering' },
        { entity_id: 'u-1', module_key: 'unknown_module', title: 'Ignored' },
      ];
      searchDocumentRepository.search.mockResolvedValueOnce(results);

      const res = await service.search('  alice  ', user);

      expect(permissionResolverService.resolve).toHaveBeenCalledWith(user);
      expect(searchDocumentRepository.search).toHaveBeenCalledWith(
        'ent-1',
        'org-1',
        'alice',
        ['EMP_DIRECTORY', 'ORG_DEPARTMENTS'],
      );
      expect(res).toEqual({
        modules: [
          { label: 'Employees', route: '/employee/directory' },
          { label: 'Departments', route: '/organisation/departments' },
        ],
        results,
      });
    });

    it('caps extracted matching modules to at most 5 entries', async () => {
      const results = [
        { module_key: 'employees' },
        { module_key: 'departments' },
        { module_key: 'designations' },
        { module_key: 'clients' },
        { module_key: 'projects' },
        { module_key: 'announcements' },
        { module_key: 'roles' },
      ];
      searchDocumentRepository.search.mockResolvedValueOnce(results);

      const res = await service.search('a', user);

      expect(res.modules).toHaveLength(5);
      expect(res.modules.map((m) => m.label)).toEqual([
        'Employees',
        'Departments',
        'Designations',
        'Clients',
        'Projects',
      ]);
    });
  });

  describe('getRecentSearches', () => {
    it('returns recent searches scoped by userId and enterpriseId', async () => {
      const items = [{ id: 'rs-1', query: 'alice' }];
      recentSearchRepository.findByUser.mockResolvedValueOnce(items);

      const res = await service.getRecentSearches(user);

      expect(recentSearchRepository.findByUser).toHaveBeenCalledWith(
        'user-1',
        'ent-1',
      );
      expect(res).toBe(items);
    });
  });

  describe('saveRecentSearch', () => {
    it('saves recent search with tenant and user metadata', async () => {
      const dto = {
        query: 'acme',
        entity_id: 'c-1',
        entity_type: 'client',
        title: 'Acme Corp',
        route: '/project/clients/c-1',
      };

      await service.saveRecentSearch(dto, user);

      expect(recentSearchRepository.save).toHaveBeenCalledWith({
        enterprise_id: 'ent-1',
        organization_id: 'org-1',
        user_id: 'user-1',
        query: 'acme',
        entity_id: 'c-1',
        entity_type: 'client',
        title: 'Acme Corp',
        route: '/project/clients/c-1',
      });
    });
  });
});
