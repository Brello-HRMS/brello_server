import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { AttendanceService } from './attendance.service';
import { AttendanceMode } from '../enums/attendance-mode.enum';
import { AttendanceStatus } from '../enums/attendance-status.enum';
import { GeoStatus } from '../enums/geo-status.enum';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'u-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('AttendanceService (check-in / check-out + edge & negative cases)', () => {
  let recordRepo: any;
  let sessionRepo: any;
  let approvalRepo: any;
  let ruleResolver: any;
  let auditContext: any;
  let redisService: any;
  let dataSource: any;
  let notificationService: any;
  let service: AttendanceService;

  const baseRule = {
    id: 'rule-1',
    full_day_hours: 8,
    half_day_hours: 4,
    overtime_after_hours: 9,
    allow_multiple_checkins: false,
    require_geo_fencing: true,
    allow_remote_in: false,
    require_remote_reason: true,
    remote_approval_required: true,
    weekly_off_id: null,
  };
  const baseShift = {
    id: 'sh-1',
    name: 'General',
    start_time: '09:00',
    end_time: '18:00',
    late_grace_minutes: 15,
    allow_multiple_checkins: false,
    is_night_shift: false,
  };
  const baseGeoFence = {
    id: 'geo-1',
    office_name: 'HQ',
    latitude: 12.9716,
    longitude: 77.5946,
    radius_meters: 200,
  };

  beforeEach(() => {
    jest.useRealTimers();
    recordRepo = {
      findForEmployeeOnDate: jest.fn().mockResolvedValue(null),
      findById: jest.fn().mockResolvedValue(null),
      create: jest.fn(async (d) => ({ id: 'rec-1', worked_minutes: 0, ...d })),
      update: jest.fn().mockResolvedValue(undefined),
      findWeekRecords: jest.fn().mockResolvedValue([]),
      findWeeklyOff: jest.fn().mockResolvedValue(null),
    };
    sessionRepo = {
      findOpenSession: jest.fn().mockResolvedValue(null),
      findByRecord: jest.fn().mockResolvedValue([]),
      create: jest.fn(async (d) => ({ id: 'ses-1', ...d })),
      update: jest.fn().mockResolvedValue(undefined),
      claimOpenSessionCheckout: jest.fn().mockResolvedValue(true),
    };
    approvalRepo = {
      findByRecord: jest.fn().mockResolvedValue(null),
      create: jest.fn(async (d) => ({ id: 'app-1', ...d })),
    };
    ruleResolver = {
      resolveForEmployee: jest.fn().mockResolvedValue({
        rule: { ...baseRule },
        shift: { ...baseShift },
        geoFence: { ...baseGeoFence },
      }),
    };
    auditContext = { setPreValue: jest.fn() };
    redisService = { publish: jest.fn().mockResolvedValue(undefined) };
    dataSource = { getRepository: jest.fn() };
    notificationService = {
      resolveUserInfo: jest.fn().mockResolvedValue({ name: 'Asha' }),
      notifyManagerAndOrgAdmins: jest.fn().mockResolvedValue(undefined),
      getFrontendUrl: jest.fn(() => 'http://localhost:5173'),
    };

    service = new AttendanceService(
      recordRepo,
      sessionRepo,
      approvalRepo,
      ruleResolver,
      auditContext,
      redisService,
      dataSource,
      notificationService,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // ── Negative Cases: Check-In ───────────────────────────────────────────────

  it('rejects unpaired or non-finite GPS coordinates on checkIn and checkOut', async () => {
    await expect(
      service.checkIn(user, { latitude: 12.97 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.checkIn(user, { longitude: 77.59 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.checkIn(user, { latitude: Number.NaN, longitude: 77.59 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.checkIn(user, { latitude: 95, longitude: 77.59 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.checkIn(user, { latitude: 12.97, longitude: -190 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.checkOut(user, { latitude: 12.97 }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('blocks duplicate open session or second check-in when multiple disabled', async () => {
    sessionRepo.findOpenSession.mockResolvedValueOnce({ id: 'open-1' });
    await expect(service.checkIn(user, {})).rejects.toBeInstanceOf(
      ConflictException,
    );

    sessionRepo.findOpenSession.mockResolvedValueOnce(null);
    recordRepo.findForEmployeeOnDate.mockResolvedValueOnce({
      id: 'rec-existing',
    });
    await expect(service.checkIn(user, {})).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('blocks check-in on approved ON_LEAVE day', async () => {
    recordRepo.findForEmployeeOnDate.mockResolvedValueOnce({
      id: 'rec-leave',
      attendance_status: AttendanceStatus.ON_LEAVE,
      first_check_in_at: null,
    });
    await expect(
      service.checkIn(user, { latitude: 12.9716, longitude: 77.5946 }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('blocks check-in when payroll period is locked', async () => {
    dataSource.getRepository.mockReturnValue({
      findOne: jest.fn().mockResolvedValue({ id: 'pr-locked' }),
    });
    await expect(
      service.checkIn(user, { latitude: 12.9716, longitude: 77.5946 }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('enforces GPS requirement, geo-fence config, remote disallow, and remote reason required', async () => {
    await expect(service.checkIn(user, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );

    ruleResolver.resolveForEmployee.mockResolvedValueOnce({
      rule: { ...baseRule },
      shift: baseShift,
      geoFence: null,
    });
    await expect(
      service.checkIn(user, { latitude: 12.9716, longitude: 77.5946 }),
    ).rejects.toBeInstanceOf(NotFoundException);

    // Outside radius (Mumbai vs Bangalore) when remote disabled
    await expect(
      service.checkIn(user, { latitude: 19.076, longitude: 72.8777 }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Outside radius with remote enabled, but missing required remote_reason
    ruleResolver.resolveForEmployee.mockResolvedValueOnce({
      rule: {
        ...baseRule,
        allow_remote_in: true,
        require_remote_reason: true,
        remote_approval_required: true,
      },
      shift: baseShift,
      geoFence: baseGeoFence,
    });
    await expect(
      service.checkIn(user, {
        latitude: 19.076,
        longitude: 72.8777,
        remote_reason: '   ',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(approvalRepo.create).not.toHaveBeenCalled();
  });

  // ── Edge Cases: Check-In ───────────────────────────────────────────────────

  it('completes office check-in, publishes SSE update, and avoids duplicate RemoteApproval on multi-session', async () => {
    const officeRes = await service.checkIn(user, {
      latitude: 12.9716,
      longitude: 77.5946,
    });
    expect(officeRes.attendance_mode).toBe(AttendanceMode.OFFICE_IN);
    expect(officeRes.geo_status).toBe(GeoStatus.VALID);
    expect(redisService.publish).toHaveBeenCalledWith(
      'notifications:user:u-1',
      expect.stringContaining('ATTENDANCE_UPDATED'),
    );

    // First remote check-in creates RemoteApproval
    ruleResolver.resolveForEmployee.mockResolvedValue({
      rule: {
        ...baseRule,
        allow_multiple_checkins: true,
        allow_remote_in: true,
        remote_approval_required: true,
      },
      shift: baseShift,
      geoFence: baseGeoFence,
    });
    const remoteRes = await service.checkIn(user, {
      latitude: 19.076,
      longitude: 72.8777,
      remote_reason: 'Client site',
    });
    expect(remoteRes.attendance_mode).toBe(AttendanceMode.REMOTE_IN);
    expect(remoteRes.attendance_status).toBe(AttendanceStatus.PENDING_APPROVAL);
    expect(approvalRepo.create).toHaveBeenCalledTimes(1);

    // Second remote session on same record skips duplicate approval creation
    recordRepo.findForEmployeeOnDate.mockResolvedValueOnce({
      id: 'rec-1',
      date: '2026-12-03',
      first_check_in_at: new Date(),
      attendance_status: AttendanceStatus.PENDING_APPROVAL,
      is_late: false,
    });
    approvalRepo.findByRecord.mockResolvedValueOnce({ id: 'app-1' });
    await service.checkIn(user, {
      latitude: 19.076,
      longitude: 72.8777,
      remote_reason: 'Still at client site',
    });
    expect(approvalRepo.create).toHaveBeenCalledTimes(1);
  });

  it('upgrades a pre-materialized ABSENT/HOLIDAY record when employee checks in', async () => {
    recordRepo.findForEmployeeOnDate.mockResolvedValueOnce({
      id: 'rec-absent',
      date: '2026-12-03',
      first_check_in_at: null,
      attendance_status: AttendanceStatus.ABSENT,
      notes: null,
    });
    const res = await service.checkIn(user, {
      latitude: 12.9716,
      longitude: 77.5946,
    });
    expect(res.attendance_id).toBe('rec-absent');
    expect(recordRepo.create).not.toHaveBeenCalled();
    expect(recordRepo.update).toHaveBeenCalledWith(
      'rec-absent',
      expect.objectContaining({
        first_check_in_at: expect.any(Date),
      }),
    );
  });

  // ── Check-Out & Concurrency Cases ──────────────────────────────────────────

  it('throws NotFoundException on checkOut when no open session or closed record today', async () => {
    await expect(service.checkOut(user, {})).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('returns idempotent summary on checkOut if today already checked out', async () => {
    const outAt = new Date('2026-12-03T18:05:00Z');
    recordRepo.findForEmployeeOnDate.mockResolvedValueOnce({
      id: 'rec-1',
      attendance_mode: AttendanceMode.OFFICE_IN,
      last_check_out_at: outAt,
      worked_minutes: 510,
      attendance_status: AttendanceStatus.PRESENT,
      is_half_day: false,
      is_overtime: false,
      overtime_minutes: 0,
    });

    const res = await service.checkOut(user, {});
    expect(res.attendance_session_id).toBeNull();
    expect(res.worked_minutes).toBe(510);
    expect((res as any).already_checked_out).toBe(true);
  });

  it('rejects checkOut when checkOutAt is earlier than checkInAt or payroll locked', async () => {
    const futureCheckIn = new Date(Date.now() + 60 * 60_000);
    sessionRepo.findOpenSession.mockResolvedValueOnce({
      id: 'ses-1',
      attendance_record_id: 'rec-1',
      check_in_at: futureCheckIn,
    });
    recordRepo.findById.mockResolvedValueOnce({
      id: 'rec-1',
      date: '2026-12-03',
      attendance_mode: AttendanceMode.OFFICE_IN,
      attendance_status: AttendanceStatus.PRESENT,
    });
    await expect(service.checkOut(user, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );

    sessionRepo.findOpenSession.mockResolvedValueOnce({
      id: 'ses-1',
      attendance_record_id: 'rec-1',
      check_in_at: new Date(Date.now() - 3600_000),
    });
    recordRepo.findById.mockResolvedValueOnce({
      id: 'rec-1',
      date: '2026-12-03',
    });
    dataSource.getRepository.mockReturnValue({
      findOne: jest.fn().mockResolvedValue({ id: 'pr-locked' }),
    });
    await expect(service.checkOut(user, {})).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('aggregates multi-session checkout minutes and enforces atomic session claim', async () => {
    const checkIn1 = new Date('2026-12-03T09:00:00');
    const checkOut1 = new Date('2026-12-03T13:00:00');
    const checkIn2 = new Date('2026-12-03T14:00:00');
    const checkOut2 = new Date('2026-12-03T19:30:00');

    sessionRepo.findByRecord.mockResolvedValueOnce([
      {
        id: 'ses-1',
        check_in_at: checkIn1,
        check_out_at: checkOut1,
        worked_minutes: 240,
      },
      { id: 'ses-2', check_in_at: checkIn2, check_out_at: null },
    ]);

    const computed = await service.applyCheckout({
      session: { id: 'ses-2', check_in_at: checkIn2 } as any,
      record: {
        id: 'rec-1',
        first_check_in_at: checkIn1,
        attendance_status: AttendanceStatus.PRESENT,
      } as any,
      rule: { ...baseRule } as any,
      shift: { ...baseShift } as any,
      checkOutAt: checkOut2,
      performedBy: 'u-1',
    });

    // 240 + 330 = 570 mins (9h30m) => 30 mins overtime after 9h
    expect(computed.worked_minutes).toBe(570);
    expect(computed.is_overtime).toBe(true);
    expect(computed.overtime_minutes).toBe(30);
    expect(computed.attendance_status).toBe(AttendanceStatus.PRESENT);

    // Concurrent claim failure throws ConflictException
    sessionRepo.claimOpenSessionCheckout.mockResolvedValueOnce(false);
    await expect(
      service.applyCheckout({
        session: { id: 'ses-2', check_in_at: checkIn2 } as any,
        record: { id: 'rec-1' } as any,
        rule: { ...baseRule } as any,
        shift: { ...baseShift } as any,
        checkOutAt: checkOut2,
        performedBy: 'u-1',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  // ── preCheckCheckIn & getToday Night Shift Fallback ────────────────────────

  it('preCheckCheckIn returns safe defaults when no rule is assigned and evaluates remote/multiple flags', async () => {
    ruleResolver.resolveForEmployee.mockRejectedValueOnce(
      new NotFoundException('none'),
    );
    const noRule = await service.preCheckCheckIn(user, 12.97, 77.59);
    expect(noRule.is_late).toBe(false);
    expect(noRule.shift_start).toBeNull();

    // Outside radius -> is_remote: true
    const remoteCheck = await service.preCheckCheckIn(user, 19.076, 72.8777);
    expect(remoteCheck.is_remote).toBe(true);
    expect(remoteCheck.geo_fencing_enabled).toBe(true);
    expect(remoteCheck.allow_remote_in).toBe(false);
  });

  it('getToday preserves live open night-shift session from previous day after midnight', async () => {
    const yesterdayCheckIn = new Date(Date.now() - 4 * 3600_000);
    sessionRepo.findOpenSession.mockResolvedValueOnce({
      id: 'ses-night',
      attendance_record_id: 'rec-night',
      check_in_at: yesterdayCheckIn,
    });
    // Day record lookup misses today, then falls back to openSession record lookup by ID
    recordRepo.findForEmployeeOnDate.mockResolvedValue(null);
    recordRepo.findById.mockResolvedValueOnce({
      id: 'rec-night',
      date: '2026-12-02',
      attendance_mode: AttendanceMode.OFFICE_IN,
      attendance_status: AttendanceStatus.PRESENT,
      first_check_in_at: yesterdayCheckIn,
      last_check_out_at: null,
      worked_minutes: 0,
    });
    sessionRepo.findByRecord.mockResolvedValueOnce([
      { id: 'ses-night', check_in_at: yesterdayCheckIn, check_out_at: null },
    ]);

    const today = await service.getToday(user);
    expect(today.live_session).toBe(true);
    expect(today.attendance_id).toBe('rec-night');
    expect(today.attendance_session_id).toBe('ses-night');
    expect(today.worked_seconds).toBeGreaterThanOrEqual(4 * 3600 - 5);
    expect(today.geo_fencing_enabled).toBe(true);
  });

  it('allows remote check-in without GPS when allow_remote_in is enabled, and updates mode on multi-session', async () => {
    ruleResolver.resolveForEmployee.mockResolvedValue({
      rule: {
        ...baseRule,
        require_geo_fencing: true,
        allow_remote_in: true,
        allow_multiple_checkins: true,
        require_remote_reason: true,
        remote_approval_required: false,
      },
      shift: baseShift,
      geoFence: baseGeoFence,
    });
    recordRepo.findForEmployeeOnDate.mockResolvedValueOnce({
      id: 'rec-multi',
      date: '2026-12-03',
      first_check_in_at: new Date(),
      attendance_status: AttendanceStatus.PRESENT,
      attendance_mode: AttendanceMode.OFFICE_IN,
      is_late: false,
    });

    const res = await service.checkIn(user, { remote_reason: 'Field visit' });
    expect(res.attendance_mode).toBe(AttendanceMode.REMOTE_IN);
    expect(recordRepo.update).toHaveBeenCalledWith(
      'rec-multi',
      expect.objectContaining({
        attendance_mode: AttendanceMode.REMOTE_IN,
        remote_reason: 'Field visit',
      }),
    );
  });

  it('allows employee to check out with fallback rule/shift when ruleResolver fails mid-shift', async () => {
    const started = new Date(Date.now() - 2 * 3600_000);
    sessionRepo.findOpenSession.mockResolvedValueOnce({
      id: 'ses-open',
      attendance_record_id: 'rec-open',
      check_in_at: started,
    });
    recordRepo.findById.mockResolvedValueOnce({
      id: 'rec-open',
      date: '2026-12-03',
      first_check_in_at: started,
      attendance_mode: AttendanceMode.OFFICE_IN,
      attendance_status: AttendanceStatus.PRESENT,
      rule_id: 'deleted-rule',
      shift_id: 'deleted-shift',
    });
    sessionRepo.findByRecord.mockResolvedValueOnce([
      { id: 'ses-open', check_in_at: started, check_out_at: null },
    ]);
    ruleResolver.resolveForEmployee.mockRejectedValueOnce(
      new NotFoundException('Unassigned'),
    );

    const res = await service.checkOut(user, {});
    expect(res.attendance_id).toBe('rec-open');
    expect(res.worked_minutes).toBeGreaterThanOrEqual(119);
  });
  it('peers board filters to people who are in before paging and leaves the caller out', async () => {
    const row = (id: string) => ({
      record: { employee_id: id, first_check_in_at: null },
      first_name: id,
      middle_name: null,
      last_name: null,
      department_name: null,
    });
    recordRepo.dailyPreview = jest.fn().mockResolvedValue({
      rows: [row('a'), row(user.userId), row('b')],
      total: 3,
    });
    const peers = await service.getPeersToday({
      ...user,
      organizationId: 'org-peers',
    });
    expect(peers.map((p: any) => p.id)).toEqual(['a', 'b']);
    const filters = recordRepo.dailyPreview.mock.calls[0][0];
    expect(filters.attendanceStatuses).toContain(AttendanceStatus.PRESENT);
    expect(filters.limit).toBe(51);
  });

  it('team board returns everyone without a limit and pages each list with one', async () => {
    const loaded = {
      loggedIn: [{ id: '1' }, { id: '2' }, { id: '3' }],
      notLoggedIn: [{ id: '4' }],
    };
    jest
      .spyOn(service as any, 'loadTeamAttendanceToday')
      .mockResolvedValue(loaded);
    const u = { ...user, organizationId: 'org-team' };

    const all = await service.getTeamAttendanceToday(u);
    expect(all.loggedIn).toHaveLength(3);
    expect(all.loggedIn_total).toBe(3);

    const paged: any = await service.getTeamAttendanceToday(u, {
      page: 2,
      limit: 2,
    });
    expect(paged.loggedIn.map((x: any) => x.id)).toEqual(['3']);
    expect(paged.notLoggedIn).toEqual([]);
    expect(paged.loggedIn_total).toBe(3);
  });
});
