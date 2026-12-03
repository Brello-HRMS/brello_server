import { NotFoundException } from '@nestjs/common';
import { VariableResolverService } from './variable-resolver.service';
import type { UserRepository } from '../../../user/repositories/user.repository';
import type { EmployeeSalaryEngine } from '../../../payroll/services/employee-salary.service';
import type { OrganizationProfileService } from '../../../organization/services/organization-profile.service';
import type { SignatoryRepository } from '../../signatories/repositories/signatory.repository';
import type { LetterSettingsService } from '../../settings/services/letter-settings.service';
import type { LoggedInUser } from '../../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'hr-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('VariableResolverService', () => {
  let userRepository: { findById: jest.Mock };
  let employeeSalaryEngine: { getEmployeeSalaryStructure: jest.Mock };
  let organizationProfileService: { findByOrganizationId: jest.Mock };
  let signatoryRepository: {
    findOneByOrg: jest.Mock;
    findDefaultForOrg: jest.Mock;
  };
  let letterSettingsService: { get: jest.Mock };
  let service: VariableResolverService;

  const baseEmployee = {
    id: 'emp-1',
    organization_id: 'org-1',
    fullName: 'Asha Rao',
    user_profile: {
      employee_id: 'EMP-007',
      joining_date: '2026-01-15T00:00:00.000Z',
    },
    designation: { title: 'Senior Engineer' },
    department: { name: 'Platform' },
  };

  beforeEach(() => {
    userRepository = {
      findById: jest.fn().mockResolvedValue({ ...baseEmployee }),
    };
    employeeSalaryEngine = {
      getEmployeeSalaryStructure: jest.fn().mockResolvedValue({
        ctc: 1200000,
        components: [
          { component_name: 'Basic', value: 50000 },
          { component_name: 'HRA', value: 25000 },
        ],
      }),
    };
    organizationProfileService = {
      findByOrganizationId: jest.fn().mockResolvedValue({
        name: 'Acme Pvt Ltd',
        address: '221B Baker St',
        city: 'Bengaluru',
        state: 'KA',
        zip_code: '560001',
      }),
    };
    signatoryRepository = {
      findOneByOrg: jest.fn().mockResolvedValue({
        id: 'sig-1',
        name: 'Sarah Thomas',
        designation: 'HR Manager',
      }),
      findDefaultForOrg: jest.fn().mockResolvedValue({
        id: 'sig-default',
        name: 'Default Signer',
        designation: 'Director',
      }),
    };
    letterSettingsService = {
      get: jest.fn().mockResolvedValue({ date_format: 'DD MMM YYYY' }),
    };

    service = new VariableResolverService(
      userRepository as unknown as UserRepository,
      employeeSalaryEngine as unknown as EmployeeSalaryEngine,
      organizationProfileService as unknown as OrganizationProfileService,
      signatoryRepository as unknown as SignatoryRepository,
      letterSettingsService as unknown as LetterSettingsService,
    );
  });

  describe('resolve', () => {
    it('resolves all employee, payroll, organization, and system variables cleanly', async () => {
      const result = await service.resolve(user, 'emp-1');

      expect(userRepository.findById).toHaveBeenCalledWith('emp-1');
      expect(letterSettingsService.get).toHaveBeenCalledWith(user);
      expect(
        organizationProfileService.findByOrganizationId,
      ).toHaveBeenCalledWith('org-1');
      expect(result.missing).toEqual([]);
      expect(result.values).toEqual(
        expect.objectContaining({
          employee_name: 'Asha Rao',
          employee_code: 'EMP-007',
          doj: '15 Jan 2026',
          designation: 'Senior Engineer',
          department: 'Platform',
          ctc: '₹12,00,000',
          organization_name: 'Acme Pvt Ltd',
          organization_address: '221B Baker St, Bengaluru, KA, 560001',
        }),
      );
      expect(result.values.today_date).toMatch(/^\d{2} [A-Z][a-z]{2} \d{4}$/);
    });

    it('throws NotFoundException when employee is not found or belongs to another org', async () => {
      userRepository.findById.mockResolvedValueOnce(null);
      await expect(service.resolve(user, 'emp-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );

      userRepository.findById.mockResolvedValueOnce({
        ...baseEmployee,
        organization_id: 'other-org',
      });
      await expect(service.resolve(user, 'emp-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('handles salary lookup errors and reports non-nullable missing fields without flagging nullable or deferred keys', async () => {
      userRepository.findById.mockResolvedValueOnce({
        id: 'emp-2',
        organization_id: 'org-1',
        fullName: '   ',
        user_profile: null,
        designation: null,
        department: null,
      });
      employeeSalaryEngine.getEmployeeSalaryStructure.mockRejectedValueOnce(
        new Error('no salary'),
      );
      organizationProfileService.findByOrganizationId.mockResolvedValueOnce(
        null,
      );

      const result = await service.resolve(user, 'emp-2');

      expect(result.values.ctc).toBe('');
      expect(result.values.employee_code).toBe('');
      expect(result.values.doj).toBe('');
      expect(result.values.organization_address).toBe('');
      expect(result.missing).toEqual(['employee_name', 'organization_name']);
    });
  });

  describe('getSalaryTable', () => {
    it('maps salary structure components and total CTC', async () => {
      const table = await service.getSalaryTable('emp-1');

      expect(table).toEqual({
        components: [
          { component_name: 'Basic', amount: 50000 },
          { component_name: 'HRA', amount: 25000 },
        ],
        total: 1200000,
      });
    });

    it('defaults total to 0 when ctc is missing', async () => {
      employeeSalaryEngine.getEmployeeSalaryStructure.mockResolvedValueOnce({
        ctc: null,
        components: [{ component_name: 'Basic', value: 10000 }],
      });

      const table = await service.getSalaryTable('emp-1');
      expect(table).toEqual({
        components: [{ component_name: 'Basic', amount: 10000 }],
        total: 0,
      });
    });

    it('returns null when salary is empty or throws', async () => {
      employeeSalaryEngine.getEmployeeSalaryStructure.mockResolvedValueOnce(
        null,
      );
      await expect(service.getSalaryTable('emp-1')).resolves.toBeNull();

      employeeSalaryEngine.getEmployeeSalaryStructure.mockResolvedValueOnce({
        ctc: 100,
        components: [],
      });
      await expect(service.getSalaryTable('emp-1')).resolves.toBeNull();

      employeeSalaryEngine.getEmployeeSalaryStructure.mockRejectedValueOnce(
        new Error('db err'),
      );
      await expect(service.getSalaryTable('emp-1')).resolves.toBeNull();
    });
  });

  describe('getSignatory', () => {
    it('returns requested signatory when found in organization', async () => {
      const res = await service.getSignatory('org-1', 'sig-1');

      expect(signatoryRepository.findOneByOrg).toHaveBeenCalledWith(
        'sig-1',
        'org-1',
      );
      expect(signatoryRepository.findDefaultForOrg).not.toHaveBeenCalled();
      expect(res).toEqual({ name: 'Sarah Thomas', designation: 'HR Manager' });
    });

    it('falls back to org default signatory when signatoryId is null or not found', async () => {
      const fromNull = await service.getSignatory('org-1', null);
      expect(signatoryRepository.findOneByOrg).not.toHaveBeenCalled();
      expect(signatoryRepository.findDefaultForOrg).toHaveBeenCalledWith(
        'org-1',
      );
      expect(fromNull).toEqual({
        name: 'Default Signer',
        designation: 'Director',
      });

      signatoryRepository.findOneByOrg.mockResolvedValueOnce(null);
      const fromMissing = await service.getSignatory('org-1', 'sig-missing');
      expect(fromMissing).toEqual({
        name: 'Default Signer',
        designation: 'Director',
      });
    });

    it('returns null when neither explicit nor default signatory exists', async () => {
      signatoryRepository.findDefaultForOrg.mockResolvedValueOnce(null);
      await expect(service.getSignatory('org-1', null)).resolves.toBeNull();
    });
  });
});
