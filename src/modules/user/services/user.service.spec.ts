import { UserService } from './user.service';

describe('UserService.mapDepartmentAndDesignation', () => {
  let service: UserService;
  let userRepository: any;
  let departmentRepository: any;
  let designationRepository: any;

  const actor = { userId: 'a-1', organizationId: 'org-1' } as any;

  beforeEach(() => {
    userRepository = {
      findById: jest.fn().mockResolvedValue({
        id: 'u-1',
        organization_id: 'org-1',
        department_id: 'dept-old',
        designation_id: 'des-old',
      }),
    };
    departmentRepository = {
      mapDepartment: jest.fn(),
      departmentBelongsToOrg: jest.fn().mockResolvedValue(true),
    };
    designationRepository = {
      mapDesignation: jest.fn(),
      designationBelongsToOrg: jest.fn().mockResolvedValue(true),
    };
    service = new UserService(
      userRepository,
      departmentRepository,
      designationRepository,
      {} as any,
      {} as any,
    );
  });

  it('only fills empty fields by default (original behaviour)', async () => {
    await service.mapDepartmentAndDesignation(
      { userId: 'u-1', departmentId: 'dept-new', designationId: 'des-new' },
      actor,
    );
    expect(departmentRepository.mapDepartment).not.toHaveBeenCalled();
    expect(designationRepository.mapDesignation).not.toHaveBeenCalled();
  });

  it('moves the user when overwrite is set', async () => {
    await service.mapDepartmentAndDesignation(
      {
        userId: 'u-1',
        departmentId: 'dept-new',
        designationId: 'des-new',
        overwrite: true,
      },
      actor,
    );
    expect(departmentRepository.mapDepartment).toHaveBeenCalledWith(
      'u-1',
      'dept-new',
    );
    expect(designationRepository.mapDesignation).toHaveBeenCalledWith(
      'u-1',
      'des-new',
    );
  });

  it('does not touch a field that was not sent, even with overwrite', async () => {
    await service.mapDepartmentAndDesignation(
      { userId: 'u-1', departmentId: 'dept-new', overwrite: true },
      actor,
    );
    expect(departmentRepository.mapDepartment).toHaveBeenCalled();
    expect(designationRepository.mapDesignation).not.toHaveBeenCalled();
  });

  it('rejects a department from another organization', async () => {
    departmentRepository.departmentBelongsToOrg.mockResolvedValue(false);
    await expect(
      service.mapDepartmentAndDesignation(
        { userId: 'u-1', departmentId: 'dept-other', overwrite: true },
        actor,
      ),
    ).rejects.toThrow('not found');
    expect(departmentRepository.departmentBelongsToOrg).toHaveBeenCalledWith(
      'dept-other',
      'org-1',
    );
    expect(departmentRepository.mapDepartment).not.toHaveBeenCalled();
  });

  it('rejects a designation from another organization', async () => {
    designationRepository.designationBelongsToOrg.mockResolvedValue(false);
    await expect(
      service.mapDepartmentAndDesignation(
        {
          userId: 'u-1',
          departmentId: 'dept-new',
          designationId: 'des-other',
          overwrite: true,
        },
        actor,
      ),
    ).rejects.toThrow('not found');
    expect(departmentRepository.mapDepartment).not.toHaveBeenCalled();
    expect(designationRepository.mapDesignation).not.toHaveBeenCalled();
  });
});
