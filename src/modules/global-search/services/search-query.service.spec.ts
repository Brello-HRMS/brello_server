import { BadRequestException, NotFoundException } from '@nestjs/common';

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
      deleteById: jest.fn().mockResolvedValue(true),
      clearAll: jest.fn().mockResolvedValue(undefined),
    } as any;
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
          { label: 'Departments', route: '/organisation/department' },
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

    it("404s when the recent search is not the caller's", async () => {
      (recentSearchRepository as any).deleteById.mockResolvedValueOnce(false);
      await expect(
        (service as any).deleteRecentSearch('rs-unknown', user),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('deletes and clears recent searches scoped to user and enterprise', async () => {
      await (service as any).deleteRecentSearch('rs-1', user);
      expect((recentSearchRepository as any).deleteById).toHaveBeenCalledWith(
        'rs-1',
        'user-1',
        'ent-1',
      );

      await (service as any).clearRecentSearches(user);
      expect((recentSearchRepository as any).clearAll).toHaveBeenCalledWith(
        'user-1',
        'ent-1',
      );
    });
  });

  describe('caching, quick-jumps, and filters', () => {
    it('caches resolved permissions across keystrokes and returns quick-jump modules even with 0 entity hits', async () => {
      permissionResolverService.resolve.mockResolvedValue({
        modules: [
          {
            code: 'PAYROLL_OVERVIEW',
            name: 'Payroll Runs',
            path: '/admin/payroll/runs',
          },
        ],
      });

      const first = await service.search('pay', user);
      const second = await service.search('payr', user);

      expect(permissionResolverService.resolve).toHaveBeenCalledTimes(1);
      expect(first.modules).toEqual([
        { label: 'Payroll Runs', route: '/payroll/runs' },
      ]);
      expect(second.modules).toEqual([
        { label: 'Payroll Runs', route: '/payroll/runs' },
      ]);
    });

    it('supports module filters and platform admin bypass without RBAC lookup', async () => {
      const adminUser: LoggedInUser = { ...user, isPlatformAdmin: true };
      const res = await service.search('employ', adminUser, {
        module: 'employees',
        limit: 20,
      });

      expect(permissionResolverService.resolve).not.toHaveBeenCalled();
      expect(searchDocumentRepository.search).toHaveBeenCalledWith(
        'ent-1',
        'org-1',
        'employ',
        [],
        20,
        { isPlatformAdmin: true, moduleKey: 'employees' },
      );
      expect(res.modules).toContainEqual({
        label: 'Employees',
        route: '/employee/directory',
      });
    });

    it('returns empty modules and results when enterpriseId is missing without querying RBAC/DB', async () => {
      const noEntUser: LoggedInUser = { ...user, enterpriseId: '' };
      await expect(service.search('asha', noEntUser)).resolves.toEqual({
        modules: [],
        results: [],
      });
      expect(permissionResolverService.resolve).not.toHaveBeenCalled();
      expect(searchDocumentRepository.search).not.toHaveBeenCalled();
    });

    it('caps query length at 200 characters and omits quick-jump modules for unpermitted users', async () => {
      permissionResolverService.resolve.mockResolvedValueOnce({ modules: [] });
      const longQuery = 'department' + 'x'.repeat(250);

      const res = await service.search(longQuery, user);
      const passedQuery = searchDocumentRepository.search.mock.calls[0][2];

      expect(passedQuery).toHaveLength(200);
      expect(res.modules).toEqual([]);
    });

    it('invalidates cached permissions and evicts oldest cache entry at capacity', async () => {
      await service.search('alice', user);
      await service.search('bob', user);
      expect(permissionResolverService.resolve).toHaveBeenCalledTimes(1);

      service.invalidateUserPermissions(user.userId);
      await service.search('charlie', user);
      expect(permissionResolverService.resolve).toHaveBeenCalledTimes(2);

      permissionResolverService.resolve.mockClear();
      service.clearPermissionCache();
      for (let i = 0; i < 501; i++) {
        await service.search('alice', { ...user, userId: `user-${i}` });
      }
      await service.search('alice', { ...user, userId: 'user-0' });
      expect(permissionResolverService.resolve).toHaveBeenCalledTimes(502);
    });

    it('propagates RBAC resolution errors without caching failed lookups', async () => {
      permissionResolverService.resolve.mockRejectedValueOnce(
        new Error('RBAC down'),
      );

      await expect(service.search('alice', user)).rejects.toThrow('RBAC down');

      await service.search('alice', user);
      expect(permissionResolverService.resolve).toHaveBeenCalledTimes(2);
    });
  });

  describe('recent search validation negative cases', () => {
    it('rejects empty payload or missing user/enterprise context on saveRecentSearch', async () => {
      await expect(service.saveRecentSearch({}, user)).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        service.saveRecentSearch({ query: '   ' }, user),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.saveRecentSearch({ query: 'asha' }, { ...user, userId: '' }),
      ).rejects.toThrow(BadRequestException);
      expect(recentSearchRepository.save).not.toHaveBeenCalled();
    });

    it('rejects unsafe external, protocol-relative, and javascript recent search routes', async () => {
      for (const badRoute of [
        'javascript:alert(1)',
        'https://evil.com/phish',
        '//evil.com',
        'employee/profile/1',
        '/ok\n/injected',
      ]) {
        await expect(
          service.saveRecentSearch(
            { entity_id: 'e-1', entity_type: 'employee', route: badRoute },
            user,
          ),
        ).rejects.toThrow(BadRequestException);
      }
      expect(recentSearchRepository.save).not.toHaveBeenCalled();
    });

    it('rejects delete/clear calls when user or enterprise context is missing, and returns empty list on getRecentSearches', async () => {
      const noUser: LoggedInUser = { ...user, userId: '' };
      await expect(service.getRecentSearches(noUser)).resolves.toEqual([]);
      await expect(service.deleteRecentSearch('rs-1', noUser)).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.clearRecentSearches(noUser)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('employee route mapping and ownership scoping', () => {
    it('maps search result routes to employee routes and restricts reimbursements to owner_id', async () => {
      permissionResolverService.resolve.mockResolvedValueOnce({
        modules: [{ code: 'EMP_REIMBURSEMENT' }, { code: 'EMP_POLICY' }],
      });
      searchDocumentRepository.search.mockResolvedValueOnce([
        {
          entity_id: 'reimb-mine',
          module_key: 'reimbursements',
          title: 'Travel Expense',
          route: '/reimbursement/list',
          metadata: { owner_id: 'user-1' },
        },
        {
          entity_id: 'reimb-other',
          module_key: 'reimbursements',
          title: 'Someone Else Expense',
          route: '/reimbursement/list',
          metadata: { owner_id: 'user-2' },
        },
        {
          entity_id: 'pol-1',
          module_key: 'company_policies',
          title: 'Leave Policy',
          route: '/organisation/policy',
        },
      ]);

      const res = await service.search('expense', user);

      expect(res.results).toHaveLength(2);
      expect(res.results.map((r) => r.entity_id)).toEqual([
        'reimb-mine',
        'pol-1',
      ]);
      expect(res.results[0].route).toBe('/reimbursement/me');
      expect(res.results[1].route).toBe('/policy');
    });
  });
});
