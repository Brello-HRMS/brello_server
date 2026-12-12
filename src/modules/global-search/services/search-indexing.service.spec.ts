import { SearchIndexingService } from './search-indexing.service';
import { GlobalSearchDocumentRepository } from '../repositories/global-search-document.repository';

describe('SearchIndexingService', () => {
  let searchDocumentRepository: {
    upsert: jest.Mock;
    softDelete: jest.Mock;
  };
  let service: SearchIndexingService;

  beforeEach(() => {
    searchDocumentRepository = {
      upsert: jest.fn().mockResolvedValue(undefined),
      softDelete: jest.fn().mockResolvedValue(undefined),
    };

    service = new SearchIndexingService(
      searchDocumentRepository as unknown as GlobalSearchDocumentRepository,
    );
  });

  it('indexes and removes employee documents with optional middle_name', () => {
    service.indexEmployee(
      {
        id: 'emp-1',
        first_name: 'Asha',
        middle_name: 'K',
        last_name: 'Rao',
        email: 'asha@brello.io',
      },
      'ent-1',
      'org-1',
    );

    expect(searchDocumentRepository.upsert).toHaveBeenCalledWith({
      enterprise_id: 'ent-1',
      organization_id: 'org-1',
      entity_id: 'emp-1',
      entity_type: 'employee',
      module_key: 'employees',
      title: 'Asha K Rao',
      subtitle: 'asha@brello.io',
      keywords: 'Asha K Rao asha@brello.io',
      route: '/employee/profile/emp-1',
      permissions: ['EMP_DIRECTORY'],
      is_active: true,
    });

    service.indexEmployee(
      {
        id: 'emp-2',
        first_name: 'Bob',
        last_name: 'Lee',
        email: 'bob@brello.io',
      },
      'ent-1',
      'org-1',
    );
    expect(searchDocumentRepository.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: 'Bob Lee' }),
    );

    service.removeEmployee('emp-1', 'ent-1');
    expect(searchDocumentRepository.softDelete).toHaveBeenCalledWith(
      'ent-1',
      'emp-1',
      'employee',
    );
  });

  it('indexes and removes department and designation documents', () => {
    service.indexDepartment(
      { id: 'd-1', name: 'Engineering' },
      'ent-1',
      'org-1',
    );
    expect(searchDocumentRepository.upsert).toHaveBeenCalledWith({
      enterprise_id: 'ent-1',
      organization_id: 'org-1',
      entity_id: 'd-1',
      entity_type: 'department',
      module_key: 'departments',
      title: 'Engineering',
      subtitle: '',
      keywords: 'Engineering',
      route: '/organisation/department/d-1',
      permissions: ['ORG_DEPARTMENTS'],
      is_active: true,
    });
    service.removeDepartment('d-1', 'ent-1');
    expect(searchDocumentRepository.softDelete).toHaveBeenCalledWith(
      'ent-1',
      'd-1',
      'department',
    );

    service.indexDesignation(
      { id: 'des-1', title: 'Staff Engineer', description: 'L6' },
      'ent-1',
      'org-1',
    );
    expect(searchDocumentRepository.upsert).toHaveBeenLastCalledWith({
      enterprise_id: 'ent-1',
      organization_id: 'org-1',
      entity_id: 'des-1',
      entity_type: 'designation',
      module_key: 'designations',
      title: 'Staff Engineer',
      subtitle: 'L6',
      keywords: 'Staff Engineer',
      route: '/organisation/designation/des-1',
      permissions: ['ORG_DESIGNATIONS'],
      is_active: true,
    });
    service.removeDesignation('des-1', 'ent-1');
    expect(searchDocumentRepository.softDelete).toHaveBeenLastCalledWith(
      'ent-1',
      'des-1',
      'designation',
    );
  });

  it('indexes and removes client and project documents', () => {
    service.indexClient(
      { id: 'c-1', name: 'Acme', poc_email: 'poc@acme.com' },
      'ent-1',
      'org-1',
    );
    expect(searchDocumentRepository.upsert).toHaveBeenCalledWith({
      enterprise_id: 'ent-1',
      organization_id: 'org-1',
      entity_id: 'c-1',
      entity_type: 'client',
      module_key: 'clients',
      title: 'Acme',
      subtitle: 'poc@acme.com',
      keywords: 'Acme poc@acme.com',
      route: '/project/clients/c-1',
      permissions: ['PROJECT_CLIENTS'],
      is_active: true,
    });
    service.removeClient('c-1', 'ent-1');
    expect(searchDocumentRepository.softDelete).toHaveBeenCalledWith(
      'ent-1',
      'c-1',
      'client',
    );

    service.indexProject(
      { id: 'p-1', name: 'Apollo', client_id: 'c-1', project_status: 'ACTIVE' },
      'ent-1',
      'org-1',
    );
    expect(searchDocumentRepository.upsert).toHaveBeenLastCalledWith({
      enterprise_id: 'ent-1',
      organization_id: 'org-1',
      entity_id: 'p-1',
      entity_type: 'project',
      module_key: 'projects',
      title: 'Apollo',
      subtitle: 'ACTIVE',
      keywords: 'Apollo',
      route: '/project/clients/c-1/projects/p-1',
      permissions: ['PROJECT_PROJECTS', 'EMP_PROJECT'],
      is_active: true,
    });
    service.removeProject('p-1', 'ent-1');
    expect(searchDocumentRepository.softDelete).toHaveBeenLastCalledWith(
      'ent-1',
      'p-1',
      'project',
    );
  });

  it('indexes and removes announcement, policy, role, and holiday documents', () => {
    service.indexAnnouncement(
      { id: 'a-1', title: 'Townhall', priority: 'HIGH' },
      'ent-1',
      'org-1',
    );
    expect(searchDocumentRepository.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_type: 'announcement',
        module_key: 'announcements',
        subtitle: 'HIGH',
        route: '/announcements/list',
        permissions: ['ANNOUNCEMENT', 'EMP_ANNOUNCEMENT'],
      }),
    );
    service.removeAnnouncement('a-1', 'ent-1');
    expect(searchDocumentRepository.softDelete).toHaveBeenCalledWith(
      'ent-1',
      'a-1',
      'announcement',
    );

    service.indexPolicy(
      { id: 'pol-1', title: 'Remote Work', description: 'WFH rules' },
      'ent-1',
      'org-1',
    );
    expect(searchDocumentRepository.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({
        entity_type: 'company_policy',
        module_key: 'company_policies',
        subtitle: 'WFH rules',
        route: '/organisation/policy',
        permissions: ['ORG_POLICIES', 'EMP_POLICY'],
      }),
    );
    service.removePolicy('pol-1', 'ent-1');
    expect(searchDocumentRepository.softDelete).toHaveBeenLastCalledWith(
      'ent-1',
      'pol-1',
      'company_policy',
    );

    service.indexRole({ id: 'r-1', name: 'Admin' }, 'ent-1', 'org-1');
    expect(searchDocumentRepository.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({
        entity_type: 'role',
        module_key: 'roles',
        subtitle: '',
        route: '/access/roles',
        permissions: ['ACCESS_ROLES'],
      }),
    );
    service.removeRole('r-1', 'ent-1');
    expect(searchDocumentRepository.softDelete).toHaveBeenLastCalledWith(
      'ent-1',
      'r-1',
      'role',
    );

    service.indexHoliday(
      { id: 'h-1', name: 'Diwali', calendar_id: 'cal-1', type: 'PUBLIC' },
      'ent-1',
      'org-1',
    );
    expect(searchDocumentRepository.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({
        entity_type: 'holiday',
        module_key: 'holidays',
        subtitle: 'PUBLIC',
        route: '/attendance/holidays/cal-1',
        permissions: ['LEAVE_HOLIDAYS', 'EMP_HOLIDAY'],
      }),
    );
    service.removeHoliday('h-1', 'ent-1');
    expect(searchDocumentRepository.softDelete).toHaveBeenLastCalledWith(
      'ent-1',
      'h-1',
      'holiday',
    );
  });

  it('indexes and removes reimbursement documents with currency formatting', () => {
    service.indexReimbursement(
      { id: 'rm-1', title: 'Flight', amount: 4500 },
      'ent-1',
      'org-1',
    );
    expect(searchDocumentRepository.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_type: 'reimbursement',
        module_key: 'reimbursements',
        subtitle: 'INR 4500',
        route: '/reimbursement/list',
        permissions: ['REIMBURSEMENT', 'EMP_REIMBURSEMENT'],
      }),
    );

    service.indexReimbursement(
      { id: 'rm-2', title: 'Hotel', amount: 200, currency: 'USD' },
      'ent-1',
      'org-1',
    );
    expect(searchDocumentRepository.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ subtitle: 'USD 200' }),
    );

    service.indexReimbursement({ id: 'rm-3', title: 'Misc' }, 'ent-1', 'org-1');
    expect(searchDocumentRepository.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ subtitle: '' }),
    );

    service.removeReimbursement('rm-1', 'ent-1');
    expect(searchDocumentRepository.softDelete).toHaveBeenCalledWith(
      'ent-1',
      'rm-1',
      'reimbursement',
    );
  });

  it('logs warning and does not throw unhandled rejections when repository fails', async () => {
    searchDocumentRepository.upsert.mockRejectedValueOnce(
      new Error('DB write error'),
    );
    searchDocumentRepository.softDelete.mockRejectedValueOnce(
      new Error('DB delete error'),
    );
    const warnSpy = jest
      .spyOn(
        (service as unknown as { logger: { warn: (msg: string) => void } })
          .logger,
        'warn',
      )
      .mockImplementation(() => undefined);

    service.indexRole({ id: 'r-err', name: 'ErrRole' }, 'ent-1', 'org-1');
    service.remove('ent-1', 'r-err', 'role');

    await new Promise(process.nextTick);

    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('Search index failed [role:r-err]'),
    );
    expect(warnSpy).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('Search deindex failed [role:r-err]'),
    );
  });

  it('falls back to email for employees with blank names and skips indexing when required fields are blank', () => {
    const warnSpy = jest
      .spyOn(
        (service as unknown as { logger: { warn: (msg: string) => void } })
          .logger,
        'warn',
      )
      .mockImplementation(() => undefined);

    service.indexEmployee(
      {
        id: 'emp-blank',
        first_name: '  ',
        last_name: '',
        email: 'anon@brello.io',
      },
      'ent-1',
      'org-1',
    );
    expect(searchDocumentRepository.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'anon@brello.io' }),
    );

    searchDocumentRepository.upsert.mockClear();
    service.indexDepartment({ id: 'd-blank', name: '   ' }, 'ent-1', 'org-1');
    service.indexEmployee(
      { id: 'emp-noent', first_name: 'A', last_name: 'B', email: 'a@b.io' },
      '',
      'org-1',
    );
    service.remove('', 'emp-noent', 'employee');

    expect(searchDocumentRepository.upsert).not.toHaveBeenCalled();
    expect(searchDocumentRepository.softDelete).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });
});
