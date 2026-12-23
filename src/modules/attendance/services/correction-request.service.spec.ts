import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { CorrectionStatus } from '../enums/correction-status.enum';
import { AttendanceStatus } from '../enums/attendance-status.enum';
import { CorrectionRequestService } from './correction-request.service';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const empUser: LoggedInUser = {
  userId: 'u-emp',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-emp',
  isPlatformAdmin: false,
};

const adminUser: LoggedInUser = {
  userId: 'u-admin',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-admin',
  isPlatformAdmin: false,
};

describe('CorrectionRequestService', () => {
  let sessionRepo: any;
  let correctionRepo: any;
  let recordRepo: any;
  let shiftRepo: any;
  let ruleRepo: any;
  let attendanceService: any;
  let notificationService: any;
  let dataSource: any;
  let service: CorrectionRequestService;

  const checkIn = new Date('2026-12-01T09:00:00');
  const autoOut = new Date('2026-12-01T20:00:00');
  const validRequested = '2026-12-01T18:15:00';

  beforeEach(() => {
    sessionRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'ses-1',
        attendance_record_id: 'rec-1',
        employee_id: 'u-emp',
        organization_id: 'org-1',
        is_auto_checkout: true,
        check_in_at: checkIn,
        check_out_at: autoOut,
      }),
    };
    correctionRepo = {
      findPendingBySession: jest.fn().mockResolvedValue(null),
      findById: jest.fn(),
      create: jest.fn(async (d) => ({ id: 'cor-1', ...d })),
      update: jest.fn().mockResolvedValue(undefined),
      list: jest.fn().mockResolvedValue({ data: [], total: 0 }),
      listAdmin: jest.fn().mockResolvedValue({ data: [], total: 0 }),
    };
    recordRepo = {
      findById: jest.fn().mockResolvedValue({
        id: 'rec-1',
        date: '2026-12-01',
        shift_id: 'sh-1',
        rule_id: 'rule-1',
        worked_minutes: 660,
        correction_status: null,
      }),
      update: jest.fn().mockResolvedValue(undefined),
    };
    shiftRepo = { findOneByOrg: jest.fn().mockResolvedValue({ id: 'sh-1' }) };
    ruleRepo = { findOneByOrg: jest.fn().mockResolvedValue({ id: 'rule-1' }) };
    attendanceService = {
      applyCheckout: jest.fn().mockResolvedValue({
        worked_minutes: 555,
        attendance_status: AttendanceStatus.PRESENT,
      }),
    };
    notificationService = {
      resolveUserInfo: jest.fn().mockResolvedValue({ name: 'Asha' }),
      notifyManagerAndOrgAdmins: jest.fn().mockResolvedValue(undefined),
      broadcastAllChannels: jest.fn().mockResolvedValue(undefined),
      getFrontendUrl: jest.fn(() => 'http://localhost:5173'),
    };
    dataSource = { getRepository: jest.fn() };

    service = new CorrectionRequestService(
      sessionRepo,
      correctionRepo,
      recordRepo,
      shiftRepo,
      ruleRepo,
      attendanceService,
      notificationService,
      dataSource,
    );
  });

  it('rejects missing session, non-owner, non-auto-checkout, invalid bounds, closed window, locked payroll, and duplicates', async () => {
    sessionRepo.findOne.mockResolvedValueOnce(null);
    await expect(
      service.submit(empUser, {
        attendance_session_id: 'ses-1',
        requested_check_out_at: validRequested,
        employee_reason: 'Left early',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    sessionRepo.findOne.mockResolvedValueOnce({
      id: 'ses-1',
      employee_id: 'other-user',
    });
    await expect(
      service.submit(empUser, {
        attendance_session_id: 'ses-1',
        requested_check_out_at: validRequested,
        employee_reason: 'Left early',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    sessionRepo.findOne.mockResolvedValueOnce({
      id: 'ses-1',
      employee_id: 'u-emp',
      is_auto_checkout: false,
    });
    await expect(
      service.submit(empUser, {
        attendance_session_id: 'ses-1',
        requested_check_out_at: validRequested,
        employee_reason: 'Left early',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Before check-in
    await expect(
      service.submit(empUser, {
        attendance_session_id: 'ses-1',
        requested_check_out_at: '2026-12-01T08:00:00',
        employee_reason: 'Typo',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Invalid ISO date string (NaN must be rejected, not silently pass < and > checks)
    await expect(
      service.submit(empUser, {
        attendance_session_id: 'ses-1',
        requested_check_out_at: 'not-a-valid-date',
        employee_reason: 'Clocked out on time yesterday',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Whitespace / too-short reason
    await expect(
      service.submit(empUser, {
        attendance_session_id: 'ses-1',
        requested_check_out_at: validRequested,
        employee_reason: '   short   ',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // After auto-checkout
    await expect(
      service.submit(empUser, {
        attendance_session_id: 'ses-1',
        requested_check_out_at: '2026-12-01T21:00:00',
        employee_reason: 'Late claim',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Duplicate pending
    correctionRepo.findPendingBySession.mockResolvedValueOnce({
      id: 'cor-old',
    });
    await expect(
      service.submit(empUser, {
        attendance_session_id: 'ses-1',
        requested_check_out_at: validRequested,
        employee_reason: 'Left early',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Closed correction window
    recordRepo.findById.mockResolvedValueOnce({
      id: 'rec-1',
      date: '2026-12-01',
      correction_status: CorrectionStatus.CLOSED,
    });
    await expect(
      service.submit(empUser, {
        attendance_session_id: 'ses-1',
        requested_check_out_at: validRequested,
        employee_reason: 'Submitted too late',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Locked payroll
    dataSource.getRepository.mockReturnValueOnce({
      findOne: jest.fn().mockResolvedValue({ id: 'pr-locked' }),
    });
    await expect(
      service.submit(empUser, {
        attendance_session_id: 'ses-1',
        requested_check_out_at: validRequested,
        employee_reason: 'Payroll locked',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('creates pending correction request and approves with attendance recomputation', async () => {
    const req = await service.submit(empUser, {
      attendance_session_id: 'ses-1',
      requested_check_out_at: validRequested,
      employee_reason: 'Forgot to clock out',
    });
    expect(req.approval_status).toBe(CorrectionStatus.PENDING);
    expect(recordRepo.update).toHaveBeenCalledWith(
      'rec-1',
      expect.objectContaining({ correction_status: CorrectionStatus.PENDING }),
    );

    correctionRepo.findById.mockResolvedValueOnce({
      id: 'cor-1',
      attendance_session_id: 'ses-1',
      attendance_record_id: 'rec-1',
      employee_id: 'u-emp',
      requested_check_out_at: new Date(validRequested),
      approval_status: CorrectionStatus.PENDING,
    });
    const res = await service.approve(adminUser, 'cor-1');
    expect(res.approval_status).toBe(CorrectionStatus.APPROVED);
    expect(attendanceService.applyCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ performedBy: 'u-admin' }),
    );
    expect(notificationService.broadcastAllChannels).toHaveBeenCalled();
  });

  it('rejects correction request and refuses non-pending reviews', async () => {
    correctionRepo.findById.mockResolvedValueOnce({
      id: 'cor-1',
      attendance_record_id: 'rec-1',
      employee_id: 'u-emp',
      approval_status: CorrectionStatus.PENDING,
    });
    const res = await service.reject(adminUser, 'cor-1', {
      reviewer_notes: 'Camera shows 17:30 exit',
    });
    expect(res.approval_status).toBe(CorrectionStatus.REJECTED);

    correctionRepo.findById.mockResolvedValueOnce({
      id: 'cor-1',
      approval_status: CorrectionStatus.APPROVED,
    });
    await expect(
      service.reject(adminUser, 'cor-1', { reviewer_notes: 'duplicate' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('lists admin requests with employee details and scopes "mine" to the caller', async () => {
    const row = {
      id: 'cor-1',
      employee_id: 'u-emp',
      approval_status: 'PENDING',
      employee_name: 'Asha Rao',
      employee_code: 'E-1',
      attendance_date: '2026-12-01',
    };
    correctionRepo.listAdmin.mockResolvedValueOnce({ data: [row], total: 1 });

    const query = { approval_status: 'PENDING', page: 1, limit: 20 } as any;
    await expect(service.listAdmin(adminUser, query)).resolves.toEqual({
      data: [row],
      total: 1,
    });
    expect(correctionRepo.listAdmin).toHaveBeenCalledWith('org-1', query);

    await service.listMine(empUser, query);
    expect(correctionRepo.list).toHaveBeenCalledWith('org-1', query, 'u-emp');
  });
});
