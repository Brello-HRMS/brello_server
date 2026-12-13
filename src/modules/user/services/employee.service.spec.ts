import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { EmployeeService } from './employee.service';
import { Status } from '../../../common/enums';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { UserRoleMap } from '../../rbac/entities/user-role-map.entity';
import { Role } from '../../role/entities/role.entity';

const requesterEmp: LoggedInUser = {
  userId: 'u-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('EmployeeService — role assignment & aggregate RBAC', () => {
  let service: EmployeeService;
  let userRepository: any;
  let profileRepository: any;
  let educationRepository: any;
  let assetsRepository: any;
  let documentService: any;
  let auditService: any;
  let permissionResolver: any;
  let roleRepo: any;
  let mapRepo: any;
  let dataSource: any;

  beforeEach(() => {
    roleRepo = {
      findOne: jest.fn(),
      createQueryBuilder: jest.fn(),
    };
    mapRepo = {
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn((d) => d),
      save: jest.fn(async (d) => d),
    };
    dataSource = {
      getRepository: jest.fn((entity) => {
        if (entity === Role) return roleRepo;
        if (entity === UserRoleMap) return mapRepo;
        return {};
      }),
      createQueryRunner: jest.fn(),
    };

    userRepository = {
      findById: jest.fn(),
    };
    profileRepository = {
      findByUserId: jest.fn(),
      update: jest.fn(),
    };
    educationRepository = {
      findById: jest.fn(),
      update: jest.fn(),
    };
    assetsRepository = {
      findByUserProfileId: jest.fn().mockResolvedValue([]),
      deleteByUserProfileId: jest.fn(),
      create: jest.fn(),
    };
    documentService = {
      buildViewUrl: jest.fn((doc) => `/api/v1/documents/${doc.id}/view`),
    };
    auditService = { log: jest.fn() };
    permissionResolver = {
      hasPermission: jest.fn().mockResolvedValue(false),
    };

    service = new EmployeeService(
      dataSource,
      userRepository,
      profileRepository,
      educationRepository,
      {} as any,
      assetsRepository,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { create: jest.fn(), save: jest.fn().mockResolvedValue({}) } as any,
      { indexEmployee: jest.fn().mockResolvedValue(undefined) } as any,
      documentService,
      { sendMail: jest.fn() } as any,
      { get: jest.fn() } as any,
      auditService,
      { setPreValue: jest.fn() } as any,
      {} as any,
      permissionResolver,
    );
  });

  it('blocks non-admin access to other employee profiles and cross-org profiles, while returning full aggregate for self', async () => {
    userRepository.findById.mockResolvedValueOnce({
      id: 'u-other-org',
      organization_id: 'org-other',
    });
    await expect(
      service.getEmployeeAggregate('u-other-org', requesterEmp),
    ).rejects.toBeInstanceOf(ForbiddenException);

    userRepository.findById.mockResolvedValueOnce({
      id: 'u-2',
      organization_id: 'org-1',
    });
    await expect(
      service.getEmployeeAggregate('u-2', requesterEmp),
    ).rejects.toBeInstanceOf(ForbiddenException);

    userRepository.findById.mockResolvedValueOnce({
      id: 'u-1',
      first_name: 'Asha',
      last_name: 'Rao',
      email: 'asha@brello.io',
      phone: '+919876543210',
      status: Status.ACTIVE,
      organization_id: 'org-1',
      reports_to_id: null,
      department_id: 'dept-1',
      designation_id: 'des-1',
      department: { id: 'dept-1', name: 'Engineering' },
      designation: { id: 'des-1', title: 'SDE' },
      user_profile_id: 'prof-1',
    });
    profileRepository.findByUserId.mockResolvedValueOnce({
      id: 'prof-1',
      employee_id: 'EMP-001',
      employment_type: 'FULL_TIME',
      work_location: 'HYBRID',
      present_address: 'Bengaluru',
      documents: [
        {
          id: 'ud-1',
          name: 'PAN Card',
          category: 'PAN',
          doc_id: 'doc-1',
          status: Status.ACTIVE,
          document: { id: 'doc-1', size: 1234, mime_type: 'application/pdf' },
        },
      ],
    });

    const agg = await service.getEmployeeAggregate('u-1', requesterEmp);
    expect(agg.department).toEqual({ id: 'dept-1', name: 'Engineering' });
    expect(agg.designation).toEqual({ id: 'des-1', title: 'SDE' });
    expect(agg.documents[0]).toEqual(
      expect.objectContaining({
        url: '/api/v1/documents/doc-1/view',
        size: 1234,
        mimeType: 'application/pdf',
      }),
    );
  });

  it('rejects cross-org roleId in updateSystemAccess and assigns valid role via UserRoleMap', async () => {
    userRepository.findById.mockResolvedValue({
      id: 'u-1',
      organization_id: 'org-1',
      user_profile_id: 'prof-1',
    });
    roleRepo.findOne.mockResolvedValueOnce(null);

    await expect(
      service.updateSystemAccess('u-1', { roleId: 'role-foreign' }, 'admin-1'),
    ).rejects.toBeInstanceOf(BadRequestException);

    roleRepo.findOne.mockResolvedValueOnce({
      id: 'role-emp',
      organization_id: 'org-1',
      status: Status.ACTIVE,
    });
    const res = await service.updateSystemAccess(
      'u-1',
      { roleId: 'role-emp' },
      'admin-1',
    );
    expect(mapRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'u-1',
        role_id: 'role-emp',
        organization_id: 'org-1',
      }),
    );
    expect(res.roleId).toBe('role-emp');
  });

  it('auto-assigns org EMPLOYEE role on ensureRoleAssigned when user has no mapping yet', async () => {
    const qb = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue({ id: 'role-default-emp' }),
    };
    roleRepo.createQueryBuilder.mockReturnValue(qb);

    const roleId = await (service as any).ensureRoleAssigned('u-1', 'org-1');
    expect(roleId).toBe('role-default-emp');
    expect(mapRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'u-1',
        role_id: 'role-default-emp',
        organization_id: 'org-1',
      }),
    );
  });

  it('blocks updating education records owned by a different employee profile', async () => {
    userRepository.findById.mockResolvedValueOnce({
      id: 'u-1',
      organization_id: 'org-1',
      user_profile_id: 'prof-1',
    });
    profileRepository.findByUserId.mockResolvedValueOnce({
      id: 'prof-1',
      user_id: 'u-1',
    });
    educationRepository.findById.mockResolvedValueOnce({
      id: 'edu-9',
      user_profile_id: 'prof-other',
    });

    await expect(
      service.updateEducation('u-1', 'edu-9', {
        schoolName: 'MIT',
        degree: 'BTech',
        fieldOfStudy: 'CS',
        completionDate: '2022-05-01',
      } as any),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
