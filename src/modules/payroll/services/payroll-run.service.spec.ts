import { ConflictException, BadRequestException } from '@nestjs/common';
import { PayrollRunService } from './payroll-run.service';
import {
  FinancialMonth,
  PayoutStatus,
  PayrollRunStatus,
} from '../enums/payroll.enum';
import { PayrollRunRepository } from '../repositories/payroll-run.repository';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'u1',
  enterpriseId: 'ent1',
  organizationId: 'org1',
  appId: 'app1',
  isPlatformAdmin: false,
};

describe('PayrollRunService', () => {
  let runRepo: any;
  let itemRepo: any;
  let adjustmentRepo: any;
  let auditContext: any;
  let service: PayrollRunService;

  beforeEach(() => {
    runRepo = {
      findByPeriod: jest.fn(),
      findById: jest.fn(),
      list: jest.fn(),
      create: jest.fn(),
      save: jest.fn(),
      remove: jest.fn(),
    };
    itemRepo = {
      list: jest.fn(),
      findById: jest.fn(),
      findAllByRun: jest.fn(),
    };
    adjustmentRepo = { listAllByRun: jest.fn() };
    auditContext = { setPreValue: jest.fn() };
    service = new PayrollRunService(
      runRepo,
      itemRepo,
      adjustmentRepo,
      auditContext,
    );
  });

  describe('createRun', () => {
    it('rejects a duplicate run for the same month/year', async () => {
      runRepo.findByPeriod.mockResolvedValue({ id: 'existing' });

      await expect(
        service.createRun(user, { month: FinancialMonth.APR, year: 2026 }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(runRepo.create).not.toHaveBeenCalled();
    });

    it('creates a draft run with computed pay-period dates', async () => {
      runRepo.findByPeriod.mockResolvedValue(null);
      runRepo.create.mockImplementation((p: any) => ({
        id: 'run1',
        run_status: PayrollRunStatus.DRAFT,
        ...p,
      }));

      const run = await service.createRun(user, {
        month: FinancialMonth.APR,
        year: 2026,
      });

      const payload = runRepo.create.mock.calls[0][0];
      expect(payload.pay_period_from.toISOString().slice(0, 10)).toBe(
        '2026-04-01',
      );
      expect(payload.pay_period_to.toISOString().slice(0, 10)).toBe(
        '2026-04-30',
      );
      expect(payload.total_working_days).toBe(30); // April
      expect(payload.organization_id).toBe('org1');
      expect(run.id).toBe('run1');
    });
  });

  describe('deleteRun', () => {
    it('refuses to delete a run that is not in Draft', async () => {
      runRepo.findById.mockResolvedValue({
        id: 'run1',
        run_status: PayrollRunStatus.LOCKED,
      });

      await expect(service.deleteRun(user, 'run1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(runRepo.remove).not.toHaveBeenCalled();
    });

    it('deletes a draft run and sets audit pre-value', async () => {
      const run = { id: 'run1', run_status: PayrollRunStatus.DRAFT };
      runRepo.findById.mockResolvedValue(run);

      await service.deleteRun(user, 'run1');

      expect(auditContext.setPreValue).toHaveBeenCalledWith(run);
      expect(runRepo.remove).toHaveBeenCalledWith(run);
    });
  });
  describe('listRuns payout_status', () => {
    it('passes payout_status through to the repository', async () => {
      runRepo.list.mockResolvedValue([]);
      await service.listRuns(user, {
        payout_status: PayoutStatus.PAID,
        year: 2026,
      });
      expect(runRepo.list).toHaveBeenCalledWith('ent1', 'org1', {
        status: undefined,
        year: 2026,
        payout_status: PayoutStatus.PAID,
      });
    });

    it('returns nothing when payout_status is combined with a non-locked status', async () => {
      const res = await service.listRuns(user, {
        status: PayrollRunStatus.DRAFT,
        payout_status: PayoutStatus.PENDING,
      });
      expect(res).toEqual([]);
      expect(runRepo.list).not.toHaveBeenCalled();
    });
  });

  describe('PayrollRunRepository.list payout_status', () => {
    const build = () => {
      const orm = { find: jest.fn().mockResolvedValue([]) };
      return { orm, repo: new PayrollRunRepository(orm as any) };
    };

    it('maps published (pending payout) to locked and not disbursed', async () => {
      const { orm, repo } = build();
      await repo.list('ent1', 'org1', { payout_status: PayoutStatus.PENDING });
      expect(orm.find.mock.calls[0][0].where).toMatchObject({
        run_status: PayrollRunStatus.LOCKED,
        is_disbursed: false,
      });
    });

    it('maps paid to locked and disbursed', async () => {
      const { orm, repo } = build();
      await repo.list('ent1', 'org1', { payout_status: PayoutStatus.PAID });
      expect(orm.find.mock.calls[0][0].where).toMatchObject({
        run_status: PayrollRunStatus.LOCKED,
        is_disbursed: true,
      });
    });
  });
});
