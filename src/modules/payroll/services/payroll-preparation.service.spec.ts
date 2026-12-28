import { BadRequestException } from '@nestjs/common';
import { PayrollPreparationService } from './payroll-preparation.service';
import {
  AttendanceCutoffType,
  PayrollItemStatus,
  PayrollRunStatus,
} from '../enums/payroll.enum';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'u-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('PayrollPreparationService', () => {
  let runRepo: any;
  let itemRepo: any;
  let sourceRepo: any;
  let salaryRepo: any;
  let runService: any;
  let auditContext: any;
  let settingRepo: any;
  let service: PayrollPreparationService;

  beforeEach(() => {
    runRepo = { save: jest.fn((r) => r) };
    itemRepo = {
      findByRunKeyedByUser: jest.fn().mockResolvedValue(new Map()),
      create: jest.fn((d) => ({ ...d })),
      save: jest.fn((i) => i),
      saveMany: jest.fn((items) => items),
      countByStatus: jest.fn(),
      findAllByRun: jest.fn(),
    };
    sourceRepo = {
      findEligibleEmployees: jest.fn(),
      getAttendanceSummary: jest.fn(),
      getLeaveSummary: jest.fn(),
      findEmployeesWithPendingAttendance: jest.fn().mockResolvedValue([]),
      findEmployeesWithPendingCorrections: jest.fn().mockResolvedValue([]),
    };
    salaryRepo = { findActiveSalary: jest.fn() };
    runService = { getRun: jest.fn() };
    auditContext = { setPreValue: jest.fn() };
    settingRepo = { findOne: jest.fn().mockResolvedValue(null) };

    service = new PayrollPreparationService(
      runRepo,
      itemRepo,
      sourceRepo,
      salaryRepo,
      runService,
      auditContext,
      settingRepo,
    );
  });

  it('prepares eligible employees with attendance cutoff, LOP snapshot, and missing-salary errors', async () => {
    const run = {
      id: 'run-1',
      run_status: PayrollRunStatus.DRAFT,
      pay_period_from: new Date('2026-06-01T00:00:00Z'),
      pay_period_to: new Date('2026-06-30T00:00:00Z'),
      total_working_days: 30,
    };
    runService.getRun.mockResolvedValue(run);
    settingRepo.findOne.mockResolvedValue({
      attendance_cutoff_type: AttendanceCutoffType.FIXED_DATE,
      attendance_cutoff_value: 25,
    });
    sourceRepo.findEligibleEmployees.mockResolvedValue([
      { user_id: 'emp-1' },
      { user_id: 'emp-2' },
    ]);
    sourceRepo.getAttendanceSummary
      .mockResolvedValueOnce({
        no_data: false,
        working_days: 22,
        present_days: 20,
        absent_days: 2,
      })
      .mockResolvedValueOnce({
        no_data: true,
        working_days: 0,
        present_days: 0,
        absent_days: 0,
      });
    sourceRepo.getLeaveSummary
      .mockResolvedValueOnce({ paid_leave_days: 1, unpaid_leave_days: 1 })
      .mockResolvedValueOnce({ paid_leave_days: 0, unpaid_leave_days: 0 });
    salaryRepo.findActiveSalary
      .mockResolvedValueOnce({ id: 'sal-1', version_number: 2, ctc: 60000 })
      .mockResolvedValueOnce(null);

    const summary = await service.prepare(user, 'run-1');

    expect(auditContext.setPreValue).toHaveBeenCalledWith(run);
    expect(sourceRepo.getAttendanceSummary).toHaveBeenCalledWith(
      'org-1',
      'emp-1',
      '2026-06-01',
      '2026-06-25',
    );
    expect(summary).toMatchObject({
      run_id: 'run-1',
      total_employees: 2,
      pending: 1,
      errors: 1,
    });
    const firstSaved = itemRepo.saveMany.mock.calls[0][0][0];
    expect(firstSaved.lop_days).toBe(3); // 2 absent + 1 unpaid
    expect(firstSaved.item_status).toBe(PayrollItemStatus.PENDING);

    const secondSaved = itemRepo.saveMany.mock.calls[0][0][1];
    expect(secondSaved.total_working_days).toBe(30);
    expect(secondSaved.present_days).toBe(0);
    expect(secondSaved.lop_days).toBe(30); // no attendance and no paid leave => full-month LOP
    expect(secondSaved.item_status).toBe(PayrollItemStatus.ERROR);
    expect(secondSaved.error_message).toMatch(/No active salary structure/i);
  });

  it('keeps working_days at period expectation for sparse attendance and marks unmarked days as LOP', async () => {
    const run = {
      id: 'run-sparse',
      run_status: PayrollRunStatus.DRAFT,
      pay_period_from: new Date('2026-06-01T00:00:00Z'),
      pay_period_to: new Date('2026-06-30T00:00:00Z'),
      total_working_days: 30,
    };
    runService.getRun.mockResolvedValue(run);
    sourceRepo.findEligibleEmployees.mockResolvedValue([
      { user_id: 'emp-none' },
      { user_id: 'emp-one-absent' },
      { user_id: 'emp-one-present' },
      { user_id: 'emp-paid-leave' },
    ]);
    sourceRepo.getAttendanceSummary
      .mockResolvedValueOnce({
        no_data: true,
        working_days: 0,
        non_working_days: 0,
        present_days: 0,
        absent_days: 0,
      })
      .mockResolvedValueOnce({
        no_data: false,
        working_days: 1,
        non_working_days: 0,
        present_days: 0,
        absent_days: 1,
      })
      .mockResolvedValueOnce({
        no_data: false,
        working_days: 1,
        non_working_days: 0,
        present_days: 1,
        absent_days: 0,
      })
      .mockResolvedValueOnce({
        no_data: true,
        working_days: 0,
        non_working_days: 0,
        present_days: 0,
        absent_days: 0,
      });
    sourceRepo.getLeaveSummary
      .mockResolvedValueOnce({ paid_leave_days: 0, unpaid_leave_days: 0 })
      .mockResolvedValueOnce({ paid_leave_days: 0, unpaid_leave_days: 0 })
      .mockResolvedValueOnce({ paid_leave_days: 0, unpaid_leave_days: 0 })
      .mockResolvedValueOnce({ paid_leave_days: 5, unpaid_leave_days: 0 });
    salaryRepo.findActiveSalary.mockResolvedValue({
      id: 'sal-1',
      version_number: 1,
      ctc: 60000,
    });

    await service.prepare(user, 'run-sparse');

    const [noneSaved, oneAbsentSaved, onePresentSaved, paidLeaveSaved] =
      itemRepo.saveMany.mock.calls[0][0];

    expect(noneSaved).toMatchObject({
      total_working_days: 30,
      present_days: 0,
      lop_days: 30,
    });
    expect(oneAbsentSaved).toMatchObject({
      total_working_days: 30,
      present_days: 0,
      lop_days: 30,
    });
    expect(onePresentSaved).toMatchObject({
      total_working_days: 30,
      present_days: 1,
      lop_days: 29,
    });
    expect(paidLeaveSaved).toMatchObject({
      total_working_days: 30,
      present_days: 0,
      paid_leave_days: 5,
      lop_days: 25,
    });
  });

  it('creates one item per user even when the employee query repeats a user', async () => {
    runService.getRun.mockResolvedValue({
      id: 'run-1',
      run_status: PayrollRunStatus.DRAFT,
      pay_period_from: new Date('2026-06-01T00:00:00Z'),
      pay_period_to: new Date('2026-06-30T00:00:00Z'),
      total_working_days: 30,
    });
    sourceRepo.findEligibleEmployees.mockResolvedValue([
      { user_id: 'emp-1' },
      { user_id: 'emp-1' },
      { user_id: 'emp-2' },
    ]);
    sourceRepo.getAttendanceSummary.mockResolvedValue({
      no_data: false,
      working_days: 26,
      present_days: 26,
      absent_days: 0,
      half_days: 0,
      pending_approval_days: 0,
      overtime_minutes: 0,
      overtime_multiplier: 1,
      full_day_hours: 8,
    });
    sourceRepo.getLeaveSummary.mockResolvedValue({
      paid_leave_days: 0,
      unpaid_leave_days: 0,
      half_day_paid_leave_days: 0,
    });
    salaryRepo.findActiveSalary.mockResolvedValue({
      id: 's-1',
      version_number: 1,
      ctc: 600000,
    });

    const summary = await service.prepare(user, 'run-1');

    expect(summary.total_employees).toBe(2);
    expect(itemRepo.saveMany.mock.calls[0][0]).toHaveLength(2);
  });

  it('rejects prepare when run is not DRAFT', async () => {
    runService.getRun.mockResolvedValue({
      id: 'run-1',
      run_status: PayrollRunStatus.COMPLETED,
    });

    await expect(service.prepare(user, 'run-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('validates blocking errors and pending corrections while keeping pending attendance advisory', async () => {
    runService.getRun.mockResolvedValue({
      id: 'run-1',
      pay_period_from: '2026-06-01',
      pay_period_to: '2026-06-30',
    });
    itemRepo.countByStatus.mockResolvedValue({
      [PayrollItemStatus.PENDING]: 2,
      [PayrollItemStatus.PROCESSED]: 0,
      [PayrollItemStatus.ERROR]: 0,
    });
    itemRepo.findAllByRun.mockResolvedValue([
      { id: 'i1', user_id: 'emp-1', item_status: PayrollItemStatus.PENDING },
    ]);
    sourceRepo.findEmployeesWithPendingAttendance.mockResolvedValue(['emp-1']);
    sourceRepo.findEmployeesWithPendingCorrections.mockResolvedValue([]);

    const ok = await service.validate(user, 'run-1');
    expect(ok.can_process).toBe(true);
    expect(ok.attendance.finalized).toBe(false);

    sourceRepo.findEmployeesWithPendingCorrections.mockResolvedValue(['emp-1']);
    const blocked = await service.validate(user, 'run-1');
    expect(blocked.can_process).toBe(false);
    expect(blocked.corrections.pending_count).toBe(1);
  });

  it('deducts LOP for uncovered HALF_DAY attendance and shields half-days covered by half-day paid leave', async () => {
    const run = {
      id: 'run-2',
      run_status: PayrollRunStatus.DRAFT,
      pay_period_from: new Date('2026-06-01T00:00:00Z'),
      pay_period_to: new Date('2026-06-30T00:00:00Z'),
      total_working_days: 22,
    };
    runService.getRun.mockResolvedValue(run);
    sourceRepo.findEligibleEmployees.mockResolvedValue([
      { user_id: 'emp-uncovered' },
      { user_id: 'emp-covered' },
    ]);
    sourceRepo.getAttendanceSummary
      .mockResolvedValueOnce({
        no_data: false,
        working_days: 22,
        present_days: 21,
        absent_days: 0,
        half_days: 2,
      })
      .mockResolvedValueOnce({
        no_data: false,
        working_days: 22,
        present_days: 21,
        absent_days: 0,
        half_days: 2,
      });
    sourceRepo.getLeaveSummary
      .mockResolvedValueOnce({
        paid_leave_days: 0,
        unpaid_leave_days: 0,
        half_day_paid_leave_days: 0,
      })
      .mockResolvedValueOnce({
        paid_leave_days: 1,
        unpaid_leave_days: 0,
        half_day_paid_leave_days: 1,
      });
    salaryRepo.findActiveSalary.mockResolvedValue({
      id: 'sal-1',
      version_number: 1,
      ctc: 50000,
    });

    await service.prepare(user, 'run-2');

    const uncoveredSaved = itemRepo.saveMany.mock.calls[0][0][0];
    expect(uncoveredSaved.lop_days).toBe(1); // 2 uncovered half-days = 1 LOP day

    const coveredSaved = itemRepo.saveMany.mock.calls[0][0][1];
    expect(coveredSaved.lop_days).toBe(0); // shielded by 1.0 day of paid half-day leave
  });
});
