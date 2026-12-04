import { ConflictException } from '@nestjs/common';
import { AttendanceStatus } from '../enums/attendance-status.enum';
import { AutoCheckoutService } from './auto-checkout.service';

describe('AutoCheckoutService', () => {
  let sessionRepo: any;
  let recordRepo: any;
  let shiftRepo: any;
  let ruleRepo: any;
  let auditService: any;
  let attendanceService: any;
  let notificationService: any;
  let dataSource: any;
  let service: AutoCheckoutService;

  beforeEach(() => {
    sessionRepo = {
      find: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue(undefined),
    };
    recordRepo = {
      findById: jest.fn(),
    };
    shiftRepo = {
      findOneByOrg: jest.fn(),
    };
    ruleRepo = {
      findOneByOrg: jest.fn(),
    };
    auditService = { log: jest.fn().mockResolvedValue(undefined) };
    attendanceService = {
      applyCheckout: jest.fn().mockResolvedValue({
        worked_minutes: 600,
        attendance_status: AttendanceStatus.PRESENT,
      }),
    };
    notificationService = {
      send: jest.fn().mockResolvedValue(undefined),
      broadcastAllChannels: jest.fn().mockResolvedValue(undefined),
      getFrontendUrl: jest.fn(() => 'http://localhost:5173'),
    };
    dataSource = { getRepository: jest.fn() };

    service = new AutoCheckoutService(
      sessionRepo,
      recordRepo,
      shiftRepo,
      ruleRepo,
      auditService,
      attendanceService,
      notificationService,
      dataSource,
    );
  });

  it('closes expired open session at computed cutoff and notifies employee', async () => {
    const oldCheckIn = new Date(Date.now() - 20 * 3600_000);
    sessionRepo.find.mockResolvedValueOnce([
      {
        id: 'ses-1',
        attendance_record_id: 'rec-1',
        employee_id: 'u-1',
        organization_id: 'org-1',
        enterprise_id: 'ent-1',
        check_in_at: oldCheckIn,
      },
    ]);
    recordRepo.findById.mockResolvedValueOnce({
      id: 'rec-1',
      date: '2026-12-01',
      shift_id: 'sh-1',
      rule_id: 'rule-1',
      worked_minutes: 0,
      attendance_status: AttendanceStatus.PRESENT,
    });
    shiftRepo.findOneByOrg.mockResolvedValueOnce({
      id: 'sh-1',
      end_time: '18:00',
      is_night_shift: false,
      auto_checkout_enabled: true,
      overtime_grace_minutes: 120,
      max_session_hours: 14,
      sync_buffer_minutes: 0,
    });
    ruleRepo.findOneByOrg.mockResolvedValueOnce({ id: 'rule-1' });

    const summary = await service.processOpenSessions();
    expect(summary).toEqual({ processed: 1, skipped: 0, errors: 0 });
    expect(attendanceService.applyCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ isAutoCheckout: true }),
    );
    expect(auditService.log).toHaveBeenCalled();
    expect(notificationService.broadcastAllChannels).toHaveBeenCalled();
  });

  it('skips disabled shifts, future cutoffs, and concurrent ConflictException races', async () => {
    const recentCheckIn = new Date(Date.now() - 60_000);
    sessionRepo.find.mockResolvedValueOnce([
      {
        id: 'ses-disabled',
        attendance_record_id: 'rec-1',
        organization_id: 'org-1',
        check_in_at: new Date(Date.now() - 20 * 3600_000),
      },
      {
        id: 'ses-race',
        attendance_record_id: 'rec-2',
        organization_id: 'org-1',
        check_in_at: new Date(Date.now() - 20 * 3600_000),
      },
      {
        id: 'ses-fresh',
        attendance_record_id: 'rec-3',
        organization_id: 'org-1',
        check_in_at: recentCheckIn,
      },
    ]);

    recordRepo.findById
      .mockResolvedValueOnce({
        id: 'rec-1',
        date: '2026-12-01',
        shift_id: 'sh-off',
        rule_id: 'rule-1',
      })
      .mockResolvedValueOnce({
        id: 'rec-2',
        date: '2026-12-01',
        shift_id: 'sh-on',
        rule_id: 'rule-1',
      })
      .mockResolvedValueOnce({
        id: 'rec-3',
        date: '2026-12-03',
        shift_id: 'sh-on',
        rule_id: 'rule-1',
      });

    shiftRepo.findOneByOrg
      .mockResolvedValueOnce({ id: 'sh-off', auto_checkout_enabled: false })
      .mockResolvedValueOnce({
        id: 'sh-on',
        end_time: '18:00',
        auto_checkout_enabled: true,
        max_session_hours: 14,
      })
      .mockResolvedValueOnce({
        id: 'sh-on',
        end_time: '23:59',
        auto_checkout_enabled: true,
        overtime_grace_minutes: 180,
        max_session_hours: 14,
      });
    ruleRepo.findOneByOrg.mockResolvedValue({ id: 'rule-1' });
    attendanceService.applyCheckout.mockRejectedValueOnce(
      new ConflictException('already closed'),
    );

    const summary = await service.processOpenSessions();
    expect(summary).toEqual({ processed: 0, skipped: 3, errors: 0 });
  });

  it('sends pre-checkout reminder only within 30 minutes prior to cutoff and marks reminder_sent', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-06-15T06:00:00.000Z'));
    try {
      // Check in 13h45m ago with max_session_hours=14 -> cutoff in ~15m (inside 30m window)
      const checkInInWindow = new Date(Date.now() - (13 * 60 + 45) * 60_000);
      sessionRepo.find.mockResolvedValueOnce([
        {
          id: 'ses-warn',
          attendance_record_id: 'rec-warn',
          employee_id: 'u-1',
          organization_id: 'org-1',
          check_in_at: checkInInWindow,
        },
      ]);
      recordRepo.findById.mockResolvedValueOnce({
        id: 'rec-warn',
        shift_id: 'sh-1',
      });
      shiftRepo.findOneByOrg.mockResolvedValueOnce({
        id: 'sh-1',
        end_time: '23:59',
        is_night_shift: false,
        auto_checkout_enabled: true,
        overtime_grace_minutes: 900,
        max_session_hours: 14,
      });

      const sent = await service.sendPreCheckoutReminders();
      expect(sent).toBe(1);
      expect(notificationService.send).toHaveBeenCalled();
      expect(sessionRepo.update).toHaveBeenCalledWith('ses-warn', {
        reminder_sent: true,
      });
    } finally {
      jest.useRealTimers();
    }
  });
});
