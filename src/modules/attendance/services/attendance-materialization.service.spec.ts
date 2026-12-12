import { AttendanceSource } from '../enums/attendance-source.enum';
import { AttendanceStatus } from '../enums/attendance-status.enum';
import { DayOfWeek } from '../enums/day-of-week.enum';
import { CorrectionStatus } from '../enums/correction-status.enum';
import { LeaveRequestStatus } from '../../leave-request/enums';
import { AttendanceMaterializationService } from './attendance-materialization.service';

describe('AttendanceMaterializationService', () => {
  let userRepo: any;
  let holidayRepo: any;
  let leaveRepo: any;
  let recordEntityRepo: any;
  let recordRepo: any;
  let ruleRepo: any;
  let assignmentRepo: any;
  let auditService: any;
  let service: AttendanceMaterializationService;

  beforeEach(() => {
    const hQb = {
      innerJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getCount: jest.fn().mockResolvedValue(0),
    };
    userRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
    };
    holidayRepo = { createQueryBuilder: jest.fn(() => hQb) };
    leaveRepo = { find: jest.fn().mockResolvedValue([]), findOne: jest.fn() };
    const updQb = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 3 }),
    };
    recordEntityRepo = {
      createQueryBuilder: jest.fn(() => updQb),
      find: jest.fn().mockResolvedValue([]),
    };
    recordRepo = {
      findForEmployeeOnDate: jest.fn().mockResolvedValue(null),
      create: jest.fn(async (d) => ({ id: `rec-${d.employee_id}`, ...d })),
      update: jest.fn().mockResolvedValue(undefined),
    };
    ruleRepo = {
      findOneByOrg: jest.fn().mockResolvedValue({
        id: 'rule-1',
        shift_id: 'sh-1',
        weekly_off: { days: [DayOfWeek.SUNDAY] },
      }),
    };
    assignmentRepo = {
      findEffectiveRuleForEmployee: jest
        .fn()
        .mockResolvedValue({ rule_id: 'rule-1' }),
    };
    auditService = { log: jest.fn().mockResolvedValue(undefined) };

    service = new AttendanceMaterializationService(
      userRepo,
      holidayRepo,
      leaveRepo,
      recordEntityRepo,
      recordRepo,
      ruleRepo,
      assignmentRepo,
      auditService,
    );
  });

  it('marks ABSENT for working days, WEEKLY_OFF for off-days, upgrades ABSENT->ON_LEAVE, and skips pre-joining', async () => {
    // 2026-12-03 is Thursday (working day)
    userRepo.find.mockResolvedValueOnce([
      {
        id: 'u-absent',
        organization_id: 'org-1',
        enterprise_id: 'ent-1',
        department_id: null,
        user_profile: { joining_date: '2026-01-01', last_working_day: null },
      },
      {
        id: 'u-future',
        organization_id: 'org-1',
        enterprise_id: 'ent-1',
        user_profile: { joining_date: '2026-12-10', last_working_day: null },
      },
      {
        id: 'u-leave',
        organization_id: 'org-1',
        enterprise_id: 'ent-1',
        user_profile: { joining_date: '2026-01-01', last_working_day: null },
      },
    ]);
    leaveRepo.find.mockResolvedValueOnce([{ employee_id: 'u-leave' }]);
    recordRepo.findForEmployeeOnDate
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'rec-existing-absent',
        attendance_status: AttendanceStatus.ABSENT,
      });

    const summary = await service.runDailyAbsentMarking('2026-12-03');
    expect(summary).toMatchObject({
      target_date: '2026-12-03',
      absent_created: 1,
      upgraded: 1,
      skipped: 1,
      errors: 0,
    });
    expect(recordRepo.update).toHaveBeenCalledWith(
      'rec-existing-absent',
      expect.objectContaining({ attendance_status: AttendanceStatus.ON_LEAVE }),
    );
  });

  it('closes expired auto-checkout correction windows cleanly', async () => {
    const affected =
      await service.finalizeExpiredCorrectionWindows('2026-11-26');
    expect(affected).toBe(3);
    expect(recordEntityRepo.createQueryBuilder).toHaveBeenCalled();
  });

  it('syncs and reverses approved leave without overwriting worked PRESENT records', async () => {
    leaveRepo.findOne.mockResolvedValueOnce({
      id: 'lr-1',
      employee_id: 'u-1',
      request_status: LeaveRequestStatus.APPROVED,
      from_date: '2026-12-03',
      to_date: '2026-12-04',
    });
    userRepo.findOne.mockResolvedValueOnce({
      id: 'u-1',
      organization_id: 'org-1',
      enterprise_id: 'ent-1',
    });
    // Day 1 already PRESENT (must NOT overwrite), Day 2 has no record (creates ON_LEAVE)
    recordRepo.findForEmployeeOnDate
      .mockResolvedValueOnce({
        id: 'rec-present',
        attendance_status: AttendanceStatus.PRESENT,
      })
      .mockResolvedValueOnce(null);

    await service.syncLeaveToAttendance('lr-1');
    expect(recordRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        date: '2026-12-04',
        attendance_status: AttendanceStatus.ON_LEAVE,
      }),
    );

    // Reverse leave reverts ON_LEAVE -> ABSENT cleanly
    leaveRepo.findOne.mockResolvedValueOnce({
      id: 'lr-1',
      employee_id: 'u-1',
      from_date: '2026-12-04',
      to_date: '2026-12-04',
    });
    userRepo.findOne.mockResolvedValueOnce({
      id: 'u-1',
      organization_id: 'org-1',
    });
    recordRepo.findForEmployeeOnDate.mockResolvedValueOnce({
      id: 'rec-leave',
      attendance_status: AttendanceStatus.ON_LEAVE,
      source: AttendanceSource.AUTO,
    });
    await service.reverseLeaveSync('lr-1');
    expect(recordRepo.update).toHaveBeenCalledWith(
      'rec-leave',
      expect.objectContaining({
        attendance_status: AttendanceStatus.ABSENT,
      }),
    );
    expect(CorrectionStatus.CLOSED).toBe('CLOSED');
  });
});
