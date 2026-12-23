import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { CorrectionRequestService } from './correction-request.service';
import { CorrectionStatus } from '../enums/correction-status.enum';
import { CorrectionType } from '../enums/correction-type.enum';
import { AttendanceStatus } from '../enums/attendance-status.enum';
import { todayLocalDate } from './attendance-calc.util';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const empUser: LoggedInUser = {
  userId: 'u-emp',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-emp',
  isPlatformAdmin: false,
};
const adminUser: LoggedInUser = { ...empUser, userId: 'u-admin' };

/** A past weekday (local) with local-time helpers. */
const pastDay = (() => {
  const d = new Date();
  d.setDate(d.getDate() - 3);
  return todayLocalDate(d);
})();
const at = (hhmm: string, dayOffset = 0) => {
  const [y, m, d] = pastDay.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  return new Date(y, m - 1, d + dayOffset, hh, mm, 0, 0);
};

const rule = {
  id: 'rule-1',
  full_day_hours: 8,
  half_day_hours: 4,
  overtime_after_hours: 9,
};
const shift = {
  id: 'sh-1',
  start_time: '09:00',
  end_time: '18:00',
  late_grace_minutes: 15,
  is_night_shift: false,
};

describe('CorrectionRequestService — fix any past day', () => {
  let sessionRepo: any;
  let correctionRepo: any;
  let recordRepo: any;
  let shiftRepo: any;
  let ruleRepo: any;
  let ruleResolver: any;
  let service: CorrectionRequestService;

  beforeEach(() => {
    sessionRepo = {
      findOne: jest.fn(),
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((d) => d),
      save: jest.fn(async (d) => ({ id: 'ses-new', ...d })),
      update: jest.fn().mockResolvedValue(undefined),
    };
    correctionRepo = {
      findPendingBySession: jest.fn().mockResolvedValue(null),
      findPendingForDay: jest.fn().mockResolvedValue(null),
      findById: jest.fn(),
      create: jest.fn(async (d) => ({ id: 'cor-1', ...d })),
      update: jest.fn().mockResolvedValue(undefined),
    };
    recordRepo = {
      findById: jest.fn(),
      findForEmployeeOnDate: jest.fn().mockResolvedValue(null),
      findAnyForEmployeeOnDate: jest.fn().mockResolvedValue(null),
      create: jest.fn(async (d) => ({ id: 'rec-new', ...d })),
      update: jest.fn().mockResolvedValue(undefined),
    };
    shiftRepo = { findOneByOrg: jest.fn().mockResolvedValue(shift) };
    ruleRepo = { findOneByOrg: jest.fn().mockResolvedValue(rule) };
    ruleResolver = {
      resolveForEmployee: jest.fn().mockResolvedValue({ rule, shift }),
    };
    service = new CorrectionRequestService(
      sessionRepo,
      correctionRepo,
      recordRepo,
      shiftRepo,
      ruleRepo,
      { applyCheckout: jest.fn() } as any,
      undefined,
      { getRepository: jest.fn() } as any,
      ruleResolver,
    );
  });

  it('submits a day fix for an absent day with no record', async () => {
    const res = await service.submit(empUser, {
      correction_type: CorrectionType.ABSENT,
      date: pastDay,
      requested_check_in_at: at('09:05').toISOString(),
      requested_check_out_at: at('18:10').toISOString(),
      employee_reason: 'Biometric device was down all day',
    });
    expect(res).toMatchObject({
      correction_type: CorrectionType.ABSENT,
      attendance_date: pastDay,
      attendance_record_id: null,
      attendance_session_id: null,
      approval_status: CorrectionStatus.PENDING,
    });
    expect(recordRepo.update).not.toHaveBeenCalled();
  });

  it('uses existing record times for the side not being corrected and flags the record pending', async () => {
    recordRepo.findForEmployeeOnDate.mockResolvedValueOnce({
      id: 'rec-1',
      date: pastDay,
      first_check_in_at: at('09:40'),
      last_check_out_at: at('18:00'),
      attendance_status: AttendanceStatus.LATE,
      worked_minutes: 500,
    });
    const res = await service.submit(empUser, {
      correction_type: CorrectionType.WRONG_TIME,
      date: pastDay,
      requested_check_in_at: at('09:00').toISOString(),
      employee_reason: 'Traffic signal at gate delayed check-in',
    });
    expect(res).toMatchObject({
      attendance_record_id: 'rec-1',
      original_status: AttendanceStatus.LATE,
      requested_check_out_at: null,
    });
    expect(recordRepo.update).toHaveBeenCalledWith('rec-1', {
      correction_status: CorrectionStatus.PENDING,
      modified_by: 'u-emp',
    });
  });

  it('validates day fixes', async () => {
    const base = {
      date: pastDay,
      employee_reason: 'Forgot to check out at the end of day',
    };
    // Today / future
    await expect(
      service.submit(empUser, {
        ...base,
        correction_type: CorrectionType.MISSED_CHECK_OUT,
        date: todayLocalDate(),
        requested_check_out_at: new Date().toISOString(),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    // Type needs its time
    await expect(
      service.submit(empUser, {
        ...base,
        correction_type: CorrectionType.MISSED_CHECK_IN,
      }),
    ).rejects.toThrow(/check-in time/);
    // No check-in known anywhere
    await expect(
      service.submit(empUser, {
        ...base,
        correction_type: CorrectionType.MISSED_CHECK_OUT,
        requested_check_out_at: at('18:00').toISOString(),
      }),
    ).rejects.toThrow(/Both a check-in and a check-out/);
    // Out before in
    await expect(
      service.submit(empUser, {
        ...base,
        correction_type: CorrectionType.ABSENT,
        requested_check_in_at: at('18:00').toISOString(),
        requested_check_out_at: at('09:00').toISOString(),
      }),
    ).rejects.toThrow(/after check-in/);
    // Check-in on another day
    await expect(
      service.submit(empUser, {
        ...base,
        correction_type: CorrectionType.ABSENT,
        requested_check_in_at: at('09:00', -1).toISOString(),
        requested_check_out_at: at('18:00').toISOString(),
      }),
    ).rejects.toThrow(/on the day being corrected/);
    // On leave
    recordRepo.findForEmployeeOnDate.mockResolvedValueOnce({
      id: 'rec-1',
      attendance_status: AttendanceStatus.ON_LEAVE,
    });
    await expect(
      service.submit(empUser, {
        ...base,
        correction_type: CorrectionType.ABSENT,
        requested_check_in_at: at('09:00').toISOString(),
        requested_check_out_at: at('18:00').toISOString(),
      }),
    ).rejects.toThrow(/approved leave/);
    // Duplicate pending
    correctionRepo.findPendingForDay.mockResolvedValueOnce({ id: 'cor-0' });
    await expect(
      service.submit(empUser, {
        ...base,
        correction_type: CorrectionType.ABSENT,
        requested_check_in_at: at('09:00').toISOString(),
        requested_check_out_at: at('18:00').toISOString(),
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    // Short reason
    await expect(
      service.submit(empUser, {
        ...base,
        employee_reason: 'short',
        correction_type: CorrectionType.ABSENT,
        requested_check_in_at: at('09:00').toISOString(),
        requested_check_out_at: at('18:00').toISOString(),
      }),
    ).rejects.toThrow(/10 characters/);
  });

  it('still routes the legacy auto-checkout payload to the session flow', async () => {
    sessionRepo.findOne.mockResolvedValueOnce(null);
    await expect(
      service.submit(empUser, {
        attendance_session_id: 'ses-1',
        requested_check_out_at: at('18:00').toISOString(),
        employee_reason: 'Left at six in the evening',
      }),
    ).rejects.toThrow(/session not found/);
    expect(correctionRepo.findPendingForDay).not.toHaveBeenCalled();
  });

  it('approving an absent-day fix creates the record + session and computes the status', async () => {
    correctionRepo.findById.mockResolvedValueOnce({
      id: 'cor-1',
      employee_id: 'u-emp',
      correction_type: CorrectionType.ABSENT,
      attendance_date: pastDay,
      attendance_record_id: null,
      requested_check_in_at: at('09:00'),
      requested_check_out_at: at('18:00'),
      approval_status: CorrectionStatus.PENDING,
    });

    const res = await service.approve(adminUser, 'cor-1');

    expect(ruleResolver.resolveForEmployee).toHaveBeenCalledWith(
      'org-1',
      'u-emp',
    );
    expect(recordRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        employee_id: 'u-emp',
        date: pastDay,
        rule_id: 'rule-1',
        shift_id: 'sh-1',
      }),
    );
    expect(sessionRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        attendance_record_id: 'rec-new',
        check_in_at: at('09:00'),
        check_out_at: at('18:00'),
        worked_minutes: 540,
      }),
    );
    expect(recordRepo.update).toHaveBeenCalledWith(
      'rec-new',
      expect.objectContaining({
        first_check_in_at: at('09:00'),
        last_check_out_at: at('18:00'),
        worked_minutes: 540,
        is_late: false,
        attendance_status: AttendanceStatus.PRESENT,
        correction_status: CorrectionStatus.APPROVED,
      }),
    );
    expect(correctionRepo.update).toHaveBeenCalledWith(
      'cor-1',
      expect.objectContaining({
        attendance_record_id: 'rec-new',
        approval_status: CorrectionStatus.APPROVED,
        reviewed_by: 'u-admin',
      }),
    );
    expect(res.approval_status).toBe(CorrectionStatus.APPROVED);
  });

  it('approving a missed check-out closes the open session and keeps late status from the real check-in', async () => {
    correctionRepo.findById.mockResolvedValueOnce({
      id: 'cor-2',
      employee_id: 'u-emp',
      correction_type: CorrectionType.MISSED_CHECK_OUT,
      attendance_date: pastDay,
      attendance_record_id: 'rec-1',
      requested_check_in_at: null,
      requested_check_out_at: at('19:00'),
      approval_status: CorrectionStatus.PENDING,
    });
    recordRepo.findById.mockResolvedValueOnce({
      id: 'rec-1',
      date: pastDay,
      rule_id: 'rule-1',
      shift_id: 'sh-1',
      first_check_in_at: at('10:00'),
      last_check_out_at: null,
      attendance_status: AttendanceStatus.MISSED_CHECKOUT,
    });
    sessionRepo.find.mockResolvedValueOnce([
      { id: 's1', check_in_at: at('10:00'), check_out_at: null },
    ]);

    await service.approve(adminUser, 'cor-2');

    expect(sessionRepo.update).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({
        check_in_at: at('10:00'),
        check_out_at: at('19:00'),
        worked_minutes: 540,
      }),
    );
    expect(recordRepo.update).toHaveBeenCalledWith(
      'rec-1',
      expect.objectContaining({
        is_late: true,
        late_minutes: 45,
        worked_minutes: 540,
        attendance_status: AttendanceStatus.LATE,
      }),
    );
  });

  it('reviewers can open any request; employees only their own', async () => {
    const req = { id: 'cor-9', employee_id: 'someone-else' };
    correctionRepo.findById.mockResolvedValue(req);
    await expect(service.getOneForReviewer(adminUser, 'cor-9')).resolves.toBe(
      req,
    );
    await expect(service.getOne(empUser, 'cor-9')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
