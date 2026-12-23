import { AttendanceStatus } from '../../attendance/enums/attendance-status.enum';
import { PayrollSourceRepository } from './payroll-source.repository';

describe('PayrollSourceRepository', () => {
  let attendanceRepo: any;
  let leaveRepo: any;
  let userRepo: any;
  let repo: PayrollSourceRepository;

  beforeEach(() => {
    const attQb = {
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([]),
    };
    const ruleQb = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(null),
      getRawMany: jest.fn().mockResolvedValue([]),
    };
    attendanceRepo = {
      createQueryBuilder: jest.fn(() => attQb),
      manager: { createQueryBuilder: jest.fn(() => ruleQb) },
    };
    const leaveQb = {
      innerJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
    };
    leaveRepo = {
      createQueryBuilder: jest.fn(() => leaveQb),
    };
    userRepo = {};

    repo = new PayrollSourceRepository(userRepo, attendanceRepo, leaveRepo);
  });

  it('aggregates present, half_days, pending_approval, overtime_minutes and resolves AttendanceRule OT multiplier', async () => {
    const attQb = attendanceRepo.createQueryBuilder();
    attQb.getRawMany.mockResolvedValueOnce([
      {
        status: AttendanceStatus.PRESENT,
        count: '18',
        overtime_minutes: '120',
        sample_rule_id: 'rule-1',
      },
      {
        status: AttendanceStatus.HALF_DAY,
        count: '2',
        overtime_minutes: '0',
        sample_rule_id: 'rule-1',
      },
      {
        status: AttendanceStatus.ABSENT,
        count: '1',
        overtime_minutes: '60', // must not count OT on ABSENT if query summed valid only (mocked already filtered in SQL)
        sample_rule_id: 'rule-1',
      },
      {
        status: AttendanceStatus.WEEKLY_OFF,
        count: '8',
        overtime_minutes: '0',
        sample_rule_id: 'rule-1',
      },
    ]);
    attendanceRepo.manager.createQueryBuilder().getOne.mockResolvedValueOnce({
      id: 'rule-1',
      overtime_multiplier: '1.50',
      full_day_hours: '8.00',
    });

    const summary = await repo.getAttendanceSummary(
      'org-1',
      'u-1',
      '2026-06-01',
      '2026-06-30',
    );

    expect(summary).toEqual({
      working_days: 21, // 18 + 2 + 1
      non_working_days: 8,
      present_days: 19, // 18 + 2 * 0.5
      absent_days: 1,
      half_days: 2,
      pending_approval_days: 0,
      overtime_minutes: 180,
      overtime_multiplier: 1.5,
      full_day_hours: 8,
      no_data: false,
    });
  });

  it('tracks paid, unpaid, and half_day_paid_leave_days cleanly', async () => {
    const leaveQb = leaveRepo.createQueryBuilder();
    leaveQb.getMany.mockResolvedValueOnce([
      {
        from_date: '2026-06-10',
        to_date: '2026-06-11',
        is_half_day: false,
        leave_type: { is_paid: true },
      },
      {
        from_date: '2026-06-15',
        to_date: '2026-06-15',
        is_half_day: true,
        leave_type: { is_paid: true },
      },
      {
        from_date: '2026-06-20',
        to_date: '2026-06-20',
        is_half_day: false,
        leave_type: { is_paid: false },
      },
    ]);

    const leaveSummary = await repo.getLeaveSummary(
      'org-1',
      'u-1',
      '2026-06-01',
      '2026-06-30',
    );
    expect(leaveSummary).toEqual({
      paid_leave_days: 2.5,
      unpaid_leave_days: 1,
      half_day_paid_leave_days: 0.5,
    });
  });

  it('counts pending day fixes that have no attendance record, without duplicates', async () => {
    const attQb = attendanceRepo.createQueryBuilder();
    attQb.getRawMany.mockResolvedValueOnce([
      { employee_id: 'e-1' },
      { employee_id: 'e-2' },
    ]);
    const reqQb = attendanceRepo.manager.createQueryBuilder();
    reqQb.getRawMany.mockResolvedValueOnce([
      { employee_id: 'e-2' },
      { employee_id: 'e-3' },
    ]);

    const ids = await repo.findEmployeesWithPendingCorrections(
      'org-1',
      '2026-12-01',
      '2026-12-31',
    );

    expect(ids.sort()).toEqual(['e-1', 'e-2', 'e-3']);
    expect(reqQb.andWhere).toHaveBeenCalledWith(
      'c.attendance_date BETWEEN :fromDate AND :toDate',
      { fromDate: '2026-12-01', toDate: '2026-12-31' },
    );
  });
});
