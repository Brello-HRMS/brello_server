import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  PAYROLL_INLINE_PROCESS_LIMIT,
  PayrollProcessingService,
} from './payroll-processing.service';
import { PayrollItemStatus, PayrollRunStatus } from '../enums/payroll.enum';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'u1',
  enterpriseId: 'ent1',
  organizationId: 'org1',
  appId: 'app1',
  isPlatformAdmin: false,
};

function makeItem(overrides: any = {}) {
  return {
    id: 'item1',
    user_id: 'emp1',
    payroll_run_id: 'run1',
    total_working_days: 30,
    lop_days: 3,
    present_days: 27,
    paid_leave_days: 0,
    item_status: PayrollItemStatus.PENDING,
    ...overrides,
  };
}

function makeEngineResult() {
  return {
    gross: 10000,
    deductions_total: 500,
    net: 9500,
    employer_contribution: 1200,
    earnings: [{ name: 'Basic', value: 10000, calculated_value: 10000 }],
    deductions: [{ name: 'Tax', value: 500, calculated_value: 500 }],
    warnings: [],
  };
}

describe('PayrollProcessingService', () => {
  let runRepo: any;
  let itemRepo: any;
  let adjustmentRepo: any;
  let reimbursementRepo: any;
  let salaryRepo: any;
  let calcEngine: any;
  let runService: any;
  let auditContext: any;
  let payslipPdf: any;
  let notificationService: any;
  let service: PayrollProcessingService;

  beforeEach(() => {
    runRepo = { save: jest.fn((r) => r) };
    itemRepo = {
      findAllByRun: jest.fn(),
      findById: jest.fn(),
      countByStatus: jest.fn(),
      save: jest.fn((i) => i),
      saveMany: jest.fn((items) => items),
    };
    adjustmentRepo = {
      sumForUser: jest.fn().mockResolvedValue({ bonus: 0, deduction: 0 }),
    };
    reimbursementRepo = {
      findIncludable: jest.fn().mockResolvedValue([]),
      stampProcessed: jest.fn(),
      releaseForUser: jest.fn(),
      markPaidForRun: jest.fn(),
    };
    salaryRepo = {
      findActiveSalary: jest.fn(),
      findSalaryWithComponents: jest.fn(),
      findActiveStatutoryOverride: jest.fn().mockResolvedValue(null),
    };
    calcEngine = { calculate: jest.fn() };
    runService = { getRun: jest.fn() };
    auditContext = { setPreValue: jest.fn() };
    payslipPdf = {
      generateForRun: jest.fn().mockResolvedValue(undefined),
      getDownloadUrl: jest.fn().mockResolvedValue(null),
    };
    notificationService = {
      send: jest.fn().mockResolvedValue(undefined),
      broadcastAllChannels: jest.fn().mockResolvedValue(undefined),
      getFrontendUrl: jest.fn(() => 'http://localhost:5173'),
    };

    service = new PayrollProcessingService(
      runRepo,
      itemRepo,
      adjustmentRepo,
      reimbursementRepo,
      salaryRepo,
      calcEngine,
      runService,
      payslipPdf,
      auditContext,
      notificationService,
    );

    salaryRepo.findActiveSalary.mockResolvedValue({ id: 's1', ctc: 120000 });
    salaryRepo.findSalaryWithComponents.mockResolvedValue({
      components: [
        { component_type: 'earning', component_name: 'Basic', value: '10000' },
        { component_type: 'deduction', component_name: 'Tax', value: '500' },
      ],
    });
    calcEngine.calculate.mockResolvedValue(makeEngineResult());
  });

  describe('process', () => {
    it('feeds the attendance snapshot (LOP & working days) into the engine', async () => {
      runService.getRun.mockResolvedValue({
        id: 'run1',
        run_status: PayrollRunStatus.DRAFT,
      });
      itemRepo.findAllByRun.mockResolvedValue([makeItem()]);

      await service.process(user, 'run1');

      const [, , structure, dynamic] = calcEngine.calculate.mock.calls[0];
      expect(structure.earnings).toHaveLength(1);
      expect(structure.deductions).toHaveLength(1);
      expect(dynamic.lwp_days).toBe(3);
      expect(dynamic.total_working_days).toBe(30);
    });

    it('adds approved reimbursements on top of net and stamps them with the run id', async () => {
      runService.getRun.mockResolvedValue({
        id: 'run1',
        run_status: PayrollRunStatus.DRAFT,
      });
      const item = makeItem();
      itemRepo.findAllByRun.mockResolvedValue([item]);
      reimbursementRepo.findIncludable.mockResolvedValue([
        { id: 'r1', amount: '1000' },
        { id: 'r2', amount: '500' },
      ]);

      const result = await service.process(user, 'run1');

      expect(item.net).toBe(11000); // 9500 + 1500
      expect(item.reimbursement_total).toBe(1500);
      expect(item.item_status).toBe(PayrollItemStatus.PROCESSED);
      expect(reimbursementRepo.stampProcessed).toHaveBeenCalledWith(
        ['r1', 'r2'],
        'run1',
      );
      expect(result.processed).toBe(1);
      expect(result.errors).toBe(0);
    });

    it('marks an employee with no salary as ERROR and releases their reimbursements', async () => {
      runService.getRun.mockResolvedValue({
        id: 'run1',
        run_status: PayrollRunStatus.DRAFT,
      });
      const item = makeItem();
      itemRepo.findAllByRun.mockResolvedValue([item]);
      salaryRepo.findActiveSalary.mockResolvedValue(null);

      const result = await service.process(user, 'run1');

      expect(item.item_status).toBe(PayrollItemStatus.ERROR);
      expect(item.error_message).toMatch(/salary structure/i);
      expect(reimbursementRepo.releaseForUser).toHaveBeenCalledWith(
        'org1',
        'emp1',
        'run1',
      );
      expect(result.errors).toBe(1);
    });

    it('rolls up run totals and marks the run Completed', async () => {
      const run = { id: 'run1', run_status: PayrollRunStatus.DRAFT };
      runService.getRun.mockResolvedValue(run);
      itemRepo.findAllByRun.mockResolvedValue([makeItem()]);

      await service.process(user, 'run1');

      expect(run.run_status).toBe(PayrollRunStatus.COMPLETED);
      expect((run as any).total_net).toBe(9500);
      expect((run as any).processed_by).toBe('u1');
    });

    it('refuses to process a locked run', async () => {
      runService.getRun.mockResolvedValue({
        id: 'run1',
        run_status: PayrollRunStatus.LOCKED,
      });

      await expect(service.process(user, 'run1')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('refuses to process a run that is already processing (concurrency guard)', async () => {
      runService.getRun.mockResolvedValue({
        id: 'run1',
        run_status: PayrollRunStatus.PROCESSING,
      });

      await expect(service.process(user, 'run1')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('refuses to process a run with no prepared items', async () => {
      runService.getRun.mockResolvedValue({
        id: 'run1',
        run_status: PayrollRunStatus.DRAFT,
      });
      itemRepo.findAllByRun.mockResolvedValue([]);

      await expect(service.process(user, 'run1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('lock', () => {
    beforeEach(() => {
      itemRepo.findAllByRun.mockResolvedValue([makeItem()]);
    });

    it('locks a completed run, marks reimbursements paid, and freezes it', async () => {
      const run = {
        id: 'run1',
        run_status: PayrollRunStatus.COMPLETED,
        total_net: 9500,
      };
      runService.getRun.mockResolvedValue(run);
      itemRepo.countByStatus.mockResolvedValue({
        [PayrollItemStatus.PENDING]: 0,
        [PayrollItemStatus.PROCESSED]: 1,
        [PayrollItemStatus.ERROR]: 0,
      });

      await service.lock(user, 'run1');

      expect(reimbursementRepo.markPaidForRun).toHaveBeenCalled();
      expect(run.run_status).toBe(PayrollRunStatus.LOCKED);
      expect((run as any).locked_by).toBe('u1');
      expect(payslipPdf.generateForRun).toHaveBeenCalledWith(user, run);
    });

    it('refuses to lock when items are still pending or in error', async () => {
      runService.getRun.mockResolvedValue({
        id: 'run1',
        run_status: PayrollRunStatus.COMPLETED,
      });
      itemRepo.countByStatus.mockResolvedValue({
        [PayrollItemStatus.PENDING]: 0,
        [PayrollItemStatus.PROCESSED]: 2,
        [PayrollItemStatus.ERROR]: 1,
      });

      await expect(service.lock(user, 'run1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(reimbursementRepo.markPaidForRun).not.toHaveBeenCalled();
    });

    it('refuses to lock a run that has not been processed', async () => {
      runService.getRun.mockResolvedValue({
        id: 'run1',
        run_status: PayrollRunStatus.DRAFT,
      });

      await expect(service.lock(user, 'run1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('rejects locking an already-locked run', async () => {
      runService.getRun.mockResolvedValue({
        id: 'run1',
        run_status: PayrollRunStatus.LOCKED,
      });

      await expect(service.lock(user, 'run1')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe('disburse', () => {
    it('marks processed items paid and flags the run fully disbursed', async () => {
      const run = {
        id: 'run1',
        run_status: PayrollRunStatus.LOCKED,
      } as any;
      runService.getRun.mockResolvedValue(run);
      const item = makeItem({ item_status: PayrollItemStatus.PROCESSED });
      itemRepo.findAllByRun.mockResolvedValue([item]);

      const result = await service.disburse(user, 'run1', {
        reference: 'UTR-99',
      });

      expect(item.payout_status).toBe('paid');
      expect(item.paid_at).toBeDefined();
      expect(run.is_disbursed).toBe(true);
      expect(run.disbursement_reference).toBe('UTR-99');
      expect(result.marked_paid).toBe(1);
    });

    it('refuses to disburse a run that is not locked', async () => {
      runService.getRun.mockResolvedValue({
        id: 'run1',
        run_status: PayrollRunStatus.COMPLETED,
      });

      await expect(service.disburse(user, 'run1', {})).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('rejects disburse with 0 processed items, invalid/unprocessed item_ids, duplicate disburse, or negative net pay', async () => {
      const lockedRun = {
        id: 'run1',
        run_status: PayrollRunStatus.LOCKED,
      } as any;
      runService.getRun.mockResolvedValue(lockedRun);

      // 0 processed items
      itemRepo.findAllByRun.mockResolvedValueOnce([
        makeItem({ item_status: PayrollItemStatus.ERROR }),
      ]);
      await expect(service.disburse(user, 'run1', {})).rejects.toBeInstanceOf(
        BadRequestException,
      );

      // Unknown or error item_id in subset
      itemRepo.findAllByRun.mockResolvedValueOnce([
        makeItem({
          id: 'i1',
          item_status: PayrollItemStatus.PROCESSED,
          net: 5000,
        }),
      ]);
      await expect(
        service.disburse(user, 'run1', { item_ids: ['i1', 'missing-id'] }),
      ).rejects.toBeInstanceOf(BadRequestException);

      // Already disbursed
      itemRepo.findAllByRun.mockResolvedValueOnce([
        makeItem({
          id: 'i1',
          item_status: PayrollItemStatus.PROCESSED,
          payout_status: 'paid',
          net: 5000,
        }),
      ]);
      await expect(service.disburse(user, 'run1', {})).rejects.toBeInstanceOf(
        ConflictException,
      );

      // Negative net pay blocked from disbursement
      itemRepo.findAllByRun.mockResolvedValueOnce([
        makeItem({
          id: 'i-neg',
          item_status: PayrollItemStatus.PROCESSED,
          payout_status: 'pending',
          net: -500,
        }),
      ]);
      await expect(service.disburse(user, 'run1', {})).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('settles Rs 0 net pay (zero-attendance) processed items as paid during disburse', async () => {
      const run = { id: 'run1', run_status: PayrollRunStatus.LOCKED } as any;
      runService.getRun.mockResolvedValue(run);
      const zeroNetItem = makeItem({
        id: 'i-zero',
        item_status: PayrollItemStatus.PROCESSED,
        payout_status: 'pending',
        net: 0,
      });
      itemRepo.findAllByRun.mockResolvedValueOnce([zeroNetItem]);

      const res = await service.disburse(user, 'run1', {
        reference: '  ZERO-SETTLE  ',
      });
      expect(res.marked_paid).toBe(1);
      expect(res.is_disbursed).toBe(true);
      expect(run.disbursement_reference).toBe('ZERO-SETTLE');
    });
  });

  describe('manual deduction capping and reprocess concurrency', () => {
    it('caps manual deduction adjustments at payable net pay so net never drops below zero', async () => {
      runService.getRun.mockResolvedValue({
        id: 'run1',
        run_status: PayrollRunStatus.DRAFT,
      });
      const item = makeItem();
      itemRepo.findAllByRun.mockResolvedValue([item]);
      adjustmentRepo.sumForUser.mockResolvedValueOnce({
        bonus: 0,
        deduction: 50000,
      });
      calcEngine.calculate.mockResolvedValueOnce({
        gross: 0,
        deductions_total: 0,
        net: 0,
        employer_contribution: 0,
        earnings: [{ name: 'Basic', value: 10000, calculated_value: 0 }],
        deductions: [],
        warnings: ['No payable earnings in this period.'],
      });

      await service.process(user, 'run1');

      expect(item.gross).toBe(0);
      expect(item.deductions_total).toBe(0);
      expect(item.net).toBe(0);
      expect(item.calc_breakdown.warnings).toContain(
        'Manual deduction exceeded payable earnings and was capped to prevent negative net pay.',
      );
    });

    it('refuses reprocessItem while payroll run is actively processing', async () => {
      runService.getRun.mockResolvedValue({
        id: 'run1',
        run_status: PayrollRunStatus.PROCESSING,
      });

      await expect(
        service.reprocessItem(user, 'run1', 'item1'),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('live attendance + overtime refresh during processing', () => {
    it('refreshes live attendance, half-day LOP, and overtime before computing payout', async () => {
      const sourceRepo = {
        findEmployeesWithPendingCorrections: jest.fn().mockResolvedValue([]),
        getAttendanceSummary: jest.fn().mockResolvedValue({
          no_data: false,
          working_days: 22,
          present_days: 21,
          absent_days: 0,
          half_days: 2,
          overtime_minutes: 180,
          overtime_multiplier: 1.5,
          full_day_hours: 8,
        }),
        getLeaveSummary: jest.fn().mockResolvedValue({
          paid_leave_days: 0,
          unpaid_leave_days: 0,
          half_day_paid_leave_days: 0,
        }),
      } as any;
      const settingRepo = { findOne: jest.fn().mockResolvedValue(null) } as any;

      const liveService = new PayrollProcessingService(
        runRepo,
        itemRepo,
        adjustmentRepo,
        reimbursementRepo,
        salaryRepo,
        calcEngine,
        runService,
        payslipPdf,
        auditContext,
        notificationService,
        sourceRepo,
        settingRepo,
      );

      runService.getRun.mockResolvedValue({
        id: 'run-live',
        run_status: PayrollRunStatus.DRAFT,
        pay_period_from: new Date('2026-06-01T00:00:00Z'),
        pay_period_to: new Date('2026-06-30T00:00:00Z'),
        total_working_days: 30,
      });
      const item = makeItem({
        total_working_days: 30,
        present_days: 30,
        lop_days: 0,
      });
      itemRepo.findAllByRun.mockResolvedValue([item]);
      calcEngine.calculate.mockResolvedValue({
        ...makeEngineResult(),
        lop_deduction: 454.55,
        overtime_pay: 681.82,
      });

      await liveService.process(user, 'run-live');

      expect(item.total_working_days).toBe(22);
      expect(item.present_days).toBe(21);
      expect(item.lop_days).toBe(1);
      const [, , , dynamic] = calcEngine.calculate.mock.calls[0];
      expect(dynamic.lwp_days).toBe(1);
      expect(dynamic.total_working_days).toBe(22);
      expect(dynamic.overtime_minutes).toBe(180);
      expect(dynamic.overtime_multiplier).toBe(1.5);
      expect(dynamic.full_day_hours).toBe(8);
      expect(item.calc_breakdown.attendance).toEqual({
        total_working_days: 22,
        present_days: 21,
        paid_leave_days: 0,
        lop_days: 1,
        lop_deduction: 454.55,
        overtime_minutes: 180,
        overtime_pay: 681.82,
      });
    });

    it('recalculates full-month LOP on process() when an employee has zero attendance (no_data) and zero paid leave', async () => {
      const sourceRepo = {
        findEmployeesWithPendingCorrections: jest.fn().mockResolvedValue([]),
        getAttendanceSummary: jest.fn().mockResolvedValue({
          no_data: true,
          working_days: 0,
          non_working_days: 0,
          present_days: 0,
          absent_days: 0,
        }),
        getLeaveSummary: jest.fn().mockResolvedValue({
          paid_leave_days: 0,
          unpaid_leave_days: 0,
          half_day_paid_leave_days: 0,
        }),
      } as any;
      const settingRepo = { findOne: jest.fn().mockResolvedValue(null) } as any;

      const liveService = new PayrollProcessingService(
        runRepo,
        itemRepo,
        adjustmentRepo,
        reimbursementRepo,
        salaryRepo,
        calcEngine,
        runService,
        payslipPdf,
        auditContext,
        notificationService,
        sourceRepo,
        settingRepo,
      );

      runService.getRun.mockResolvedValue({
        id: 'run-zero',
        run_status: PayrollRunStatus.DRAFT,
        pay_period_from: new Date('2026-06-01T00:00:00Z'),
        pay_period_to: new Date('2026-06-30T00:00:00Z'),
        total_working_days: 30,
      });
      const staleItem = makeItem({
        total_working_days: 30,
        present_days: 0,
        lop_days: 0,
      });
      itemRepo.findAllByRun.mockResolvedValue([staleItem]);

      await liveService.process(user, 'run-zero');

      expect(staleItem.total_working_days).toBe(30);
      expect(staleItem.present_days).toBe(0);
      expect(staleItem.lop_days).toBe(30);
      const [, , , dynamic] = calcEngine.calculate.mock.calls[0];
      expect(dynamic.lwp_days).toBe(30);
      expect(dynamic.total_working_days).toBe(30);
    });
  });

  describe('background jobs', () => {
    let queue: { add: jest.Mock };
    let queuedService: PayrollProcessingService;

    beforeEach(() => {
      queue = { add: jest.fn().mockResolvedValue({ id: 'job1' }) };
      queuedService = new PayrollProcessingService(
        runRepo,
        itemRepo,
        adjustmentRepo,
        reimbursementRepo,
        salaryRepo,
        calcEngine,
        runService,
        payslipPdf,
        auditContext,
        notificationService,
        undefined,
        undefined,
        queue as any,
      );
    });

    const manyItems = () =>
      Array.from({ length: PAYROLL_INLINE_PROCESS_LIMIT + 1 }, (_, i) =>
        makeItem({ id: `i${i}`, user_id: `u${i}` }),
      );

    it('queues a large run and returns before computing it', async () => {
      const run = { id: 'run1', run_status: PayrollRunStatus.DRAFT };
      runService.getRun.mockResolvedValue(run);
      itemRepo.findAllByRun.mockResolvedValue(manyItems());

      const res = await queuedService.process(user, 'run1');

      expect(res.queued).toBe(true);
      expect(res.total).toBe(PAYROLL_INLINE_PROCESS_LIMIT + 1);
      expect(run.run_status).toBe(PayrollRunStatus.PROCESSING);
      expect(calcEngine.calculate).not.toHaveBeenCalled();
      expect(queue.add).toHaveBeenCalledWith(
        'process',
        expect.objectContaining({
          kind: 'process',
          runId: 'run1',
          previousStatus: PayrollRunStatus.DRAFT,
        }),
        expect.anything(),
      );
    });

    it('still processes a small run inline when the queue is available', async () => {
      const run = { id: 'run1', run_status: PayrollRunStatus.DRAFT };
      runService.getRun.mockResolvedValue(run);
      itemRepo.findAllByRun.mockResolvedValue([makeItem()]);

      const res = await queuedService.process(user, 'run1');

      expect(res.queued).toBe(false);
      expect(res.processed).toBe(1);
      expect(queue.add).not.toHaveBeenCalled();
      expect(run.run_status).toBe(PayrollRunStatus.COMPLETED);
    });

    it('processes inline when queueing fails', async () => {
      queue.add.mockRejectedValue(new Error('redis down'));
      const run = { id: 'run1', run_status: PayrollRunStatus.DRAFT };
      runService.getRun.mockResolvedValue(run);
      itemRepo.findAllByRun.mockResolvedValue(manyItems());

      const res = await queuedService.process(user, 'run1');

      expect(res.queued).toBe(false);
      expect(run.run_status).toBe(PayrollRunStatus.COMPLETED);
    });

    it('the worker computes a queued run and marks it completed', async () => {
      const run = { id: 'run1', run_status: PayrollRunStatus.PROCESSING };
      runService.getRun.mockResolvedValue(run);
      itemRepo.findAllByRun.mockResolvedValue([makeItem()]);

      const res = await queuedService.runQueuedProcess({
        kind: 'process',
        user,
        runId: 'run1',
        previousStatus: PayrollRunStatus.DRAFT,
      });

      expect(res?.processed).toBe(1);
      expect(run.run_status).toBe(PayrollRunStatus.COMPLETED);
    });

    it('puts the run back to its earlier status when processing throws', async () => {
      const run = { id: 'run1', run_status: PayrollRunStatus.PROCESSING };
      runService.getRun.mockResolvedValue(run);
      itemRepo.findAllByRun.mockResolvedValue([makeItem()]);
      salaryRepo.findActiveSalary.mockRejectedValue(new Error('db gone'));

      await expect(
        queuedService.runQueuedProcess({
          kind: 'process',
          user,
          runId: 'run1',
          previousStatus: PayrollRunStatus.COMPLETED,
        }),
      ).rejects.toThrow('db gone');
      expect(run.run_status).toBe(PayrollRunStatus.COMPLETED);
    });

    it('locks straight away and leaves payslips to the worker', async () => {
      const run = { id: 'run1', run_status: PayrollRunStatus.COMPLETED };
      runService.getRun.mockResolvedValue(run);
      itemRepo.countByStatus.mockResolvedValue({
        [PayrollItemStatus.PENDING]: 0,
        [PayrollItemStatus.PROCESSED]: 1,
        [PayrollItemStatus.ERROR]: 0,
      });
      itemRepo.findAllByRun.mockResolvedValue([
        makeItem({ item_status: PayrollItemStatus.PROCESSED }),
      ]);

      await queuedService.lock(user, 'run1');

      expect(run.run_status).toBe(PayrollRunStatus.LOCKED);
      expect(payslipPdf.generateForRun).not.toHaveBeenCalled();
      expect(queue.add).toHaveBeenCalledWith(
        'after-lock',
        { kind: 'after-lock', user, runId: 'run1' },
        expect.anything(),
      );

      await queuedService.runQueuedAfterLock({
        kind: 'after-lock',
        user,
        runId: 'run1',
      });
      expect(payslipPdf.generateForRun).toHaveBeenCalledWith(user, run);
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledTimes(1);
    });
  });
  describe('pending attendance corrections', () => {
    const run = {
      id: 'run-c',
      run_status: PayrollRunStatus.COMPLETED,
      pay_period_from: new Date('2026-06-01T00:00:00Z'),
      pay_period_to: new Date('2026-06-30T00:00:00Z'),
      total_working_days: 30,
    };

    const build = (pending: string[]) => {
      const sourceRepo = {
        findEmployeesWithPendingCorrections: jest
          .fn()
          .mockResolvedValue(pending),
      } as any;
      const settingRepo = { findOne: jest.fn().mockResolvedValue(null) } as any;
      const svc = new PayrollProcessingService(
        runRepo,
        itemRepo,
        adjustmentRepo,
        reimbursementRepo,
        salaryRepo,
        calcEngine,
        runService,
        payslipPdf,
        auditContext,
        notificationService,
        sourceRepo,
        settingRepo,
      );
      return { svc, sourceRepo };
    };

    it('rejects processing while corrections are pending, before touching the run', async () => {
      const { svc, sourceRepo } = build(['emp1', 'emp2']);
      runService.getRun.mockResolvedValue({ ...run });
      itemRepo.findAllByRun.mockResolvedValue([makeItem()]);

      await expect(svc.process(user, 'run-c')).rejects.toThrow(
        /2 employees have attendance corrections waiting for review/,
      );
      expect(
        sourceRepo.findEmployeesWithPendingCorrections,
      ).toHaveBeenCalledWith(user.organizationId, '2026-06-01', '2026-06-30');
      expect(runRepo.save).not.toHaveBeenCalled();
      expect(calcEngine.calculate).not.toHaveBeenCalled();
    });

    it('returns a machine-readable error code', async () => {
      const { svc } = build(['emp1']);
      runService.getRun.mockResolvedValue({ ...run });
      itemRepo.findAllByRun.mockResolvedValue([makeItem()]);

      const err = await svc.process(user, 'run-c').catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse()).toMatchObject({
        errorCode: 'PENDING_ATTENDANCE_CORRECTIONS',
      });
    });
  });
});
