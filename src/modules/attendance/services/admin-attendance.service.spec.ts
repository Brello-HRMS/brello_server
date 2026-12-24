import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { AttendanceMode } from '../enums/attendance-mode.enum';
import { AttendanceStatus } from '../enums/attendance-status.enum';
import { AdminAttendanceService } from './admin-attendance.service';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const admin: LoggedInUser = {
  userId: 'u-admin',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-admin',
  isPlatformAdmin: false,
};

describe('AdminAttendanceService', () => {
  let recordRepo: any;
  let sessionRepo: any;
  let ruleResolver: any;
  let auditContext: any;
  let dataSource: any;
  let service: AdminAttendanceService;

  beforeEach(() => {
    recordRepo = {
      findForEmployeeOnDate: jest.fn().mockResolvedValue(null),
      findById: jest.fn(),
      create: jest.fn(async (d) => ({ id: 'rec-1', ...d })),
      update: jest.fn().mockResolvedValue(undefined),
      softDelete: jest.fn().mockResolvedValue(undefined),
      dailyPreview: jest.fn().mockResolvedValue({ rows: [], total: 0 }),
      dailySummary: jest.fn().mockResolvedValue({}),
    };
    sessionRepo = {
      create: jest.fn(async (d) => ({ id: 'ses-1', ...d })),
      findByRecord: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue(undefined),
      deleteByRecord: jest.fn().mockResolvedValue(undefined),
    };
    ruleResolver = {
      resolveForEmployee: jest.fn().mockResolvedValue({
        rule: {
          id: 'rule-1',
          full_day_hours: 8,
          half_day_hours: 4,
          overtime_after_hours: 9,
        },
        shift: {
          id: 'sh-1',
          name: 'General',
          start_time: '09:00',
          end_time: '18:00',
          late_grace_minutes: 15,
          is_night_shift: false,
        },
      }),
    };
    auditContext = { setPreValue: jest.fn() };
    dataSource = { getRepository: jest.fn() };

    service = new AdminAttendanceService(
      recordRepo,
      sessionRepo,
      ruleResolver,
      auditContext,
      dataSource,
    );
  });

  it('rejects duplicate date, locked payroll, or check_out earlier than check_in on day shift', async () => {
    dataSource.getRepository.mockReturnValueOnce({
      findOne: jest.fn().mockResolvedValue({ id: 'pr-locked' }),
    });
    await expect(
      service.createManual(admin, {
        employee_id: 'emp-1',
        date: '2026-12-03',
        check_in: '09:00',
        check_out: '18:00',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    recordRepo.findForEmployeeOnDate.mockResolvedValueOnce({ id: 'existing' });
    await expect(
      service.createManual(admin, {
        employee_id: 'emp-1',
        date: '2026-12-03',
        check_in: '09:00',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    await expect(
      service.createManual(admin, {
        employee_id: 'emp-1',
        date: '2026-12-03',
        check_in: '18:00',
        check_out: '09:00',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('creates manual entry for cross-midnight night shift cleanly (22:00 -> 06:00)', async () => {
    ruleResolver.resolveForEmployee.mockResolvedValueOnce({
      rule: { id: 'r-night', full_day_hours: 8, half_day_hours: 4 },
      shift: {
        id: 'sh-night',
        start_time: '22:00',
        end_time: '06:00',
        late_grace_minutes: 15,
        is_night_shift: true,
      },
    });

    const res = await service.createManual(admin, {
      employee_id: 'emp-1',
      date: '2026-12-03',
      check_in: '22:00',
      check_out: '06:00',
      attendance_mode: AttendanceMode.OFFICE_IN,
    });
    expect(res.worked_hours).toBe('08:00');
    expect(res.attendance_status).toBe(AttendanceStatus.PRESENT);
    expect(sessionRepo.create).toHaveBeenCalled();
  });

  it('updates record, closes orphaned open sessions on checkout override, and blocks locked payroll delete', async () => {
    recordRepo.findById.mockResolvedValueOnce(null);
    await expect(
      service.updateRecord(admin, 'missing', { check_out: '18:00' }),
    ).rejects.toBeInstanceOf(NotFoundException);

    const checkIn = new Date(2026, 11, 3, 9, 0, 0);
    recordRepo.findById.mockResolvedValueOnce({
      id: 'rec-1',
      employee_id: 'emp-1',
      date: '2026-12-03',
      first_check_in_at: checkIn,
      last_check_out_at: null,
      attendance_mode: AttendanceMode.OFFICE_IN,
    });
    sessionRepo.findByRecord.mockResolvedValueOnce([
      { id: 'ses-open', check_in_at: checkIn, check_out_at: null },
    ]);

    await service.updateRecord(admin, 'rec-1', { check_out: '18:00' });
    expect(sessionRepo.update).toHaveBeenCalledWith(
      'ses-open',
      expect.objectContaining({ worked_minutes: 540 }),
    );

    recordRepo.findById.mockResolvedValueOnce({
      id: 'rec-1',
      date: '2026-12-03',
    });
    dataSource.getRepository.mockReturnValueOnce({
      findOne: jest.fn().mockResolvedValue({ id: 'pr-locked' }),
    });
    await expect(service.deleteRecord(admin, 'rec-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects manual attendance entry for an employee belonging to a different organization', async () => {
    dataSource.getRepository
      .mockReturnValueOnce({ findOne: jest.fn().mockResolvedValue(null) }) // PayrollRun (unlocked)
      .mockReturnValueOnce({ findOne: jest.fn().mockResolvedValue(null) }); // User not in org

    await expect(
      service.createManual(admin, {
        employee_id: 'emp-other-org',
        date: '2026-12-03',
        check_in: '09:00',
        check_out: '18:00',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(recordRepo.create).not.toHaveBeenCalled();
  });

  it('getEmployeeHistory 404s for an employee outside the organisation', async () => {
    const userRepo = { exists: jest.fn().mockResolvedValue(false) };
    dataSource.getRepository.mockReturnValueOnce(userRepo);
    recordRepo.listForEmployee = jest.fn();

    await expect(
      service.getEmployeeHistory(admin, 'emp-unknown', {} as any),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(userRepo.exists).toHaveBeenCalledWith({
      where: { id: 'emp-unknown', organization_id: 'org-1' },
    });
    expect(recordRepo.listForEmployee).not.toHaveBeenCalled();
  });
});
