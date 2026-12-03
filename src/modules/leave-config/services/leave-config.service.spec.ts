import { BadRequestException, NotFoundException } from '@nestjs/common';
import { LeaveConfigService } from './leave-config.service';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { Status } from '../../../common/enums';
import { LeaveConfigRepository } from '../repositories/leave-config.repository';
import { AuditContextService } from '../../audit/services/audit-context.service';
import { UpdateLeaveConfigDto } from '../dto/update-leave-config.dto';

const user: LoggedInUser = {
  userId: 'user-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('LeaveConfigService', () => {
  let configRepo: {
    create: jest.Mock;
    updateWithRelations: jest.Mock;
    update: jest.Mock;
    findOneWithRelations: jest.Mock;
    findCurrent: jest.Mock;
  };
  let auditContext: {
    setPreValue: jest.Mock;
  };
  let service: LeaveConfigService;

  beforeEach(() => {
    configRepo = {
      create: jest.fn((data: Record<string, unknown>) =>
        Promise.resolve({ id: 'lc-1', ...data }),
      ),
      updateWithRelations: jest.fn(),
      update: jest
        .fn()
        .mockResolvedValue({ id: 'lc-1', status: Status.ACTIVE }),
      findOneWithRelations: jest.fn(),
      findCurrent: jest.fn(),
    };
    auditContext = {
      setPreValue: jest.fn(),
    };

    service = new LeaveConfigService(
      configRepo as unknown as LeaveConfigRepository,
      auditContext as unknown as AuditContextService,
    );
  });

  describe('createDraft', () => {
    it('creates a PENDING draft leave config scoped to user org and returns its id', async () => {
      const res = await service.createDraft(user, { totalLeave: 24 });

      expect(configRepo.create).toHaveBeenCalledWith({
        total_leave: 24,
        status: Status.PENDING,
        organization_id: 'org-1',
        enterprise_id: 'ent-1',
        modified_by: 'user-1',
      });
      expect(res).toEqual({ id: 'lc-1' });
    });
  });

  describe('updateConfig', () => {
    const existing = { id: 'lc-1', organization_id: 'org-1', total_leave: 20 };

    it('sets audit preValue, transforms DTO relations, and updates config', async () => {
      configRepo.findOneWithRelations.mockResolvedValueOnce(existing);
      const updated = { ...existing, total_leave: 24 };
      configRepo.updateWithRelations.mockResolvedValueOnce(updated);

      const dto = {
        totalLeave: 24,
        leaveTypes: [
          { name: 'Casual', code: 'CL', days: 12, allowHalfDay: true },
          {
            name: 'Unpaid',
            code: 'LWP',
            days: 12,
            allowHalfDay: false,
            isPaid: false,
          },
        ],
        rules: {
          approvalRequired: true,
          maxPerMonth: 3,
          allowHalfDay: true,
          allowBackdated: true,
          maxBackdatedDays: 7,
          sandwichRule: false,
        },
      } as unknown as UpdateLeaveConfigDto;

      const res = await service.updateConfig(user, 'lc-1', dto);

      expect(auditContext.setPreValue).toHaveBeenCalledWith(existing);
      expect(configRepo.updateWithRelations).toHaveBeenCalledWith(
        'lc-1',
        { modified_by: 'user-1', total_leave: 24 },
        [
          expect.objectContaining({
            name: 'Casual',
            code: 'CL',
            days: 12,
            allow_half_day: true,
            is_paid: true,
            organization_id: 'org-1',
            enterprise_id: 'ent-1',
            modified_by: 'user-1',
          }),
          expect.objectContaining({
            name: 'Unpaid',
            code: 'LWP',
            days: 12,
            allow_half_day: false,
            is_paid: false,
            organization_id: 'org-1',
            enterprise_id: 'ent-1',
            modified_by: 'user-1',
          }),
        ],
        {
          approval_required: true,
          max_per_month: 3,
          allow_half_day: true,
          allow_backdated: true,
          max_backdated_days: 7,
          sandwich_rule: false,
          organization_id: 'org-1',
          enterprise_id: 'ent-1',
          modified_by: 'user-1',
        },
      );
      expect(res).toBe(updated);
    });

    it('handles partial update without totalLeave, leaveTypes, or rules', async () => {
      configRepo.findOneWithRelations.mockResolvedValueOnce(existing);
      configRepo.updateWithRelations.mockResolvedValueOnce(existing);

      await service.updateConfig(user, 'lc-1', {});

      expect(configRepo.updateWithRelations).toHaveBeenCalledWith(
        'lc-1',
        { modified_by: 'user-1' },
        undefined,
        undefined,
      );
    });

    it('throws NotFoundException when config is missing or updateWithRelations returns null', async () => {
      configRepo.findOneWithRelations.mockResolvedValueOnce(null);
      await expect(
        service.updateConfig(user, 'missing', {}),
      ).rejects.toBeInstanceOf(NotFoundException);

      configRepo.findOneWithRelations.mockResolvedValueOnce(existing);
      configRepo.updateWithRelations.mockResolvedValueOnce(null);
      await expect(
        service.updateConfig(user, 'lc-1', {}),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('activateConfig', () => {
    it('activates config when all validations pass', async () => {
      configRepo.findOneWithRelations.mockResolvedValueOnce({
        id: 'lc-1',
        total_leave: 20,
        leave_types: [{ days: 12 }, { days: 8 }],
        rules: {
          allow_backdated: true,
          max_backdated_days: 5,
          max_per_month: 0,
        },
      });

      await service.activateConfig(user, 'lc-1');

      expect(configRepo.update).toHaveBeenCalledWith('lc-1', {
        status: Status.ACTIVE,
        modified_by: 'user-1',
      });
    });

    it('throws BadRequestException for zero or negative total_leave', async () => {
      configRepo.findOneWithRelations.mockResolvedValueOnce({
        id: 'lc-1',
        total_leave: 0,
      });
      await expect(
        service.activateConfig(user, 'lc-1'),
      ).rejects.toBeInstanceOf(BadRequestException);

      configRepo.findOneWithRelations.mockResolvedValueOnce({
        id: 'lc-1',
        total_leave: -5,
      });
      await expect(
        service.activateConfig(user, 'lc-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('throws BadRequestException when allocated leave days do not equal total_leave', async () => {
      configRepo.findOneWithRelations.mockResolvedValueOnce({
        id: 'lc-1',
        total_leave: 20,
        leave_types: [{ days: 10 }, { days: 5 }],
      });

      await expect(service.activateConfig(user, 'lc-1')).rejects.toThrow(
        /ALLOCATION_MISMATCH/,
      );

      configRepo.findOneWithRelations.mockResolvedValueOnce({
        id: 'lc-1',
        total_leave: 20,
        leave_types: [],
      });

      await expect(service.activateConfig(user, 'lc-1')).rejects.toThrow(
        /ALLOCATION_MISMATCH/,
      );
    });

    it('throws BadRequestException when allow_backdated is true without max_backdated_days', async () => {
      configRepo.findOneWithRelations.mockResolvedValueOnce({
        id: 'lc-1',
        total_leave: 10,
        leave_types: [{ days: 10 }],
        rules: { allow_backdated: true, max_backdated_days: 0 },
      });

      await expect(service.activateConfig(user, 'lc-1')).rejects.toThrow(
        /INVALID_BACKDATED_CONFIG/,
      );
    });

    it('throws BadRequestException when max_per_month is negative', async () => {
      configRepo.findOneWithRelations.mockResolvedValueOnce({
        id: 'lc-1',
        total_leave: 10,
        leave_types: [{ days: 10 }],
        rules: { allow_backdated: false, max_per_month: -1 },
      });

      await expect(service.activateConfig(user, 'lc-1')).rejects.toThrow(
        /INVALID_MAX_PER_MONTH/,
      );
    });
  });

  describe('findOne and findCurrent', () => {
    it('findOne returns config or throws NotFoundException', async () => {
      const cfg = { id: 'lc-1' };
      configRepo.findOneWithRelations.mockResolvedValueOnce(cfg);
      await expect(service.findOne(user, 'lc-1')).resolves.toBe(cfg);
      expect(configRepo.findOneWithRelations).toHaveBeenCalledWith(
        'lc-1',
        'org-1',
      );

      configRepo.findOneWithRelations.mockResolvedValueOnce(null);
      await expect(service.findOne(user, 'missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('findCurrent returns current org config or throws NotFoundException', async () => {
      const cfg = { id: 'lc-current' };
      configRepo.findCurrent.mockResolvedValueOnce(cfg);
      await expect(service.findCurrent(user)).resolves.toBe(cfg);
      expect(configRepo.findCurrent).toHaveBeenCalledWith('org-1');

      configRepo.findCurrent.mockResolvedValueOnce(null);
      await expect(service.findCurrent(user)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
