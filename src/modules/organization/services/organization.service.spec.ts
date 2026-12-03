import { BadRequestException, NotFoundException } from '@nestjs/common';
import { OrganizationService } from './organization.service';

describe('OrganizationService', () => {
  let orgRepo: any;
  let enterpriseService: any;
  let dataSource: any;
  let userRepo: any;
  let planService: any;
  let authService: any;
  let auditContext: any;
  let service: OrganizationService;

  beforeEach(() => {
    orgRepo = {
      findBySubdomain: jest.fn().mockResolvedValue([]),
      findByName: jest.fn().mockResolvedValue(null),
    };
    enterpriseService = {};
    dataSource = { createQueryRunner: jest.fn() };
    userRepo = { findById: jest.fn() };
    planService = { findOne: jest.fn().mockResolvedValue({ id: 'plan-1' }) };
    authService = { buildAuthResponse: jest.fn() };
    auditContext = { setPreValue: jest.fn() };

    service = new OrganizationService(
      orgRepo,
      enterpriseService,
      dataSource,
      userRepo,
      planService,
      authService,
      auditContext,
    );
  });

  it('validates user presence, prior org setup, plan assignment, subdomain, and org name uniqueness in setupCompany', async () => {
    userRepo.findById.mockResolvedValueOnce(null);
    await expect(
      service.setupCompany({ user_id: 'missing', name: 'Acme', subdomain: 'acme' } as any),
    ).rejects.toBeInstanceOf(NotFoundException);

    userRepo.findById.mockResolvedValueOnce({ id: 'u-1', organization_id: 'org-1' });
    await expect(
      service.setupCompany({ user_id: 'u-1', name: 'Acme', subdomain: 'acme' } as any),
    ).rejects.toBeInstanceOf(BadRequestException);

    userRepo.findById.mockResolvedValueOnce({ id: 'u-1', organization_id: null, plan_id: null });
    await expect(
      service.setupCompany({ user_id: 'u-1', name: 'Acme', subdomain: 'acme' } as any),
    ).rejects.toBeInstanceOf(BadRequestException);

    userRepo.findById.mockResolvedValueOnce({ id: 'u-1', organization_id: null, plan_id: 'p-1' });
    orgRepo.findBySubdomain.mockResolvedValueOnce([{ id: 'existing-sub' }]);
    await expect(
      service.setupCompany({ user_id: 'u-1', name: 'Acme', subdomain: 'acme' } as any),
    ).rejects.toThrow(/Subdomain is already taken/);

    userRepo.findById.mockResolvedValueOnce({ id: 'u-1', organization_id: null, plan_id: 'p-1' });
    orgRepo.findByName.mockResolvedValueOnce({ id: 'existing-name' });
    await expect(
      service.setupCompany({ user_id: 'u-1', name: 'Acme', subdomain: 'acme-new' } as any),
    ).rejects.toThrow(/Organization name is already taken/);
  });
});
