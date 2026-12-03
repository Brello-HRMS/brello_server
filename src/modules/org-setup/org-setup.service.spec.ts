import { In, Not } from 'typeorm';
import { OrgSetupService } from './org-setup.service';

describe('OrgSetupService', () => {
  let departmentRepo: any;
  let designationRepo: any;
  let companyPolicyRepo: any;
  let payrollComponentRepo: any;
  let salaryTemplateRepo: any;
  let leaveConfigRepo: any;
  let attendanceRuleRepo: any;
  let userRepo: any;
  let service: OrgSetupService;

  beforeEach(() => {
    departmentRepo = {
      find: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    };
    designationRepo = {
      find: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    };
    companyPolicyRepo = { count: jest.fn().mockResolvedValue(0) };
    payrollComponentRepo = { count: jest.fn().mockResolvedValue(0) };
    salaryTemplateRepo = { count: jest.fn().mockResolvedValue(0) };
    leaveConfigRepo = { count: jest.fn().mockResolvedValue(0) };
    attendanceRuleRepo = { count: jest.fn().mockResolvedValue(0) };
    userRepo = { count: jest.fn().mockResolvedValue(1) };

    service = new OrgSetupService(
      departmentRepo,
      designationRepo,
      companyPolicyRepo,
      payrollComponentRepo,
      salaryTemplateRepo,
      leaveConfigRepo,
      attendanceRuleRepo,
      userRepo,
    );
  });

  it('returns 0% completion when only default/admin records exist and no seeded codes are present', async () => {
    const result = await service.getSetupStatus('org-1');

    expect(departmentRepo.count).toHaveBeenCalledWith({
      where: { organization_id: 'org-1', is_deleted: false },
    });
    expect(designationRepo.count).toHaveBeenCalledWith({
      where: { org_id: 'org-1', is_deleted: false },
    });
    expect(result).toEqual({
      totalSteps: 7,
      completedSteps: 0,
      completionPercentage: 0,
      steps: {
        DEPARTMENTS: false,
        DESIGNATIONS: false,
        COMPANY_POLICIES: false,
        PAYROLL: false,
        LEAVE: false,
        ATTENDANCE: false,
        EMPLOYEES: false,
      },
    });
  });

  it('excludes seeded default department and designation codes from counts', async () => {
    departmentRepo.find.mockResolvedValue([
      { code: 'HR' },
      { code: '' },
      { code: 'ENG' },
    ]);
    designationRepo.find.mockResolvedValue([{ code: 'SWE' }]);

    await service.getSetupStatus('org-1');

    expect(departmentRepo.find).toHaveBeenCalledWith({
      where: { is_default: true, is_deleted: false },
      select: ['code'],
    });
    expect(designationRepo.find).toHaveBeenCalledWith({
      where: { is_default: true, is_deleted: false },
      select: ['code'],
    });
    expect(departmentRepo.count).toHaveBeenCalledWith({
      where: {
        organization_id: 'org-1',
        is_deleted: false,
        code: Not(In(['HR', 'ENG'])),
      },
    });
    expect(designationRepo.count).toHaveBeenCalledWith({
      where: {
        org_id: 'org-1',
        is_deleted: false,
        code: Not(In(['SWE'])),
      },
    });
  });

  it('requires both payroll component and salary template for PAYROLL and >1 user for EMPLOYEES', async () => {
    payrollComponentRepo.count.mockResolvedValue(2);
    salaryTemplateRepo.count.mockResolvedValue(0);
    userRepo.count.mockResolvedValue(1);
    leaveConfigRepo.count.mockResolvedValue(1);

    const partial = await service.getSetupStatus('org-1');
    expect(partial.steps.PAYROLL).toBe(false);
    expect(partial.steps.EMPLOYEES).toBe(false);
    expect(partial.steps.LEAVE).toBe(true);
    expect(partial.completedSteps).toBe(1);
    expect(partial.completionPercentage).toBeCloseTo((1 / 7) * 100);

    payrollComponentRepo.count.mockResolvedValue(0);
    salaryTemplateRepo.count.mockResolvedValue(1);
    const templateOnly = await service.getSetupStatus('org-1');
    expect(templateOnly.steps.PAYROLL).toBe(false);
  });

  it('returns 100% completion when all 7 setup criteria are satisfied', async () => {
    departmentRepo.count.mockResolvedValue(1);
    designationRepo.count.mockResolvedValue(1);
    companyPolicyRepo.count.mockResolvedValue(1);
    payrollComponentRepo.count.mockResolvedValue(3);
    salaryTemplateRepo.count.mockResolvedValue(1);
    leaveConfigRepo.count.mockResolvedValue(1);
    attendanceRuleRepo.count.mockResolvedValue(1);
    userRepo.count.mockResolvedValue(2);

    const result = await service.getSetupStatus('org-1');

    expect(result).toEqual({
      totalSteps: 7,
      completedSteps: 7,
      completionPercentage: 100,
      steps: {
        DEPARTMENTS: true,
        DESIGNATIONS: true,
        COMPANY_POLICIES: true,
        PAYROLL: true,
        LEAVE: true,
        ATTENDANCE: true,
        EMPLOYEES: true,
      },
    });
  });
});
