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

describe('AttendanceService', () => {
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
    allow_multiple_checkins: false,
    require_geo_fencing: true,
    allow_remote_in: false,
    remote_approval_required: true,
    late_grace_minutes: 15,
  };
  const baseShift = {
    id: 'sh-1',
    name: 'General',
    start_time: '09:00',
    end_time: '18:00',
    allow_multiple_checkins: false,
  };
  const baseGeoFence = {
    id: 'geo-1',
    office_name: 'HQ',
    latitude: 12.9716,
    longitude: 77.5946,
    radius_meters: 200,
  };

  beforeEach(() => {
    recordRepo = {
      findForEmployeeOnDate: jest.fn().mockResolvedValue(null),
      create: jest.fn((d) => ({ id: 'rec-1', ...d })),
      updateById: jest.fn(),
    };
    sessionRepo = {
      findOpenSession: jest.fn().mockResolvedValue(null),
      create: jest.fn((d) => ({ id: 'ses-1', ...d })),
    };
    approvalRepo = { create: jest.fn(async (d) => ({ id: 'app-1', ...d })) };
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

  it('blocks duplicate open session or second check-in when disabled', async () => {
    sessionRepo.findOpenSession.mockResolvedValueOnce({ id: 'open-1' });
    await expect(service.checkIn(user, {})).rejects.toBeInstanceOf(ConflictException);

    sessionRepo.findOpenSession.mockResolvedValueOnce(null);
    recordRepo.findForEmployeeOnDate.mockResolvedValueOnce({ id: 'rec-existing' });
    await expect(service.checkIn(user, {})).rejects.toBeInstanceOf(ConflictException);
  });

  it('enforces GPS requirement, geo-fence config, and remote disallow rules', async () => {
    await expect(service.checkIn(user, {})).rejects.toBeInstanceOf(BadRequestException);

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
  });

  it('completes office check-in within radius and creates pending approval on remote check-in', async () => {
    const officeRes = await service.checkIn(user, {
      latitude: 12.9716,
      longitude: 77.5946,
    });
    expect(officeRes.attendance_mode).toBe(AttendanceMode.OFFICE_IN);
    expect(officeRes.geo_status).toBe(GeoStatus.VALID);

    ruleResolver.resolveForEmployee.mockResolvedValueOnce({
      rule: { ...baseRule, allow_remote_in: true, remote_approval_required: true },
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
    expect(approvalRepo.create).toHaveBeenCalled();
  });
});
