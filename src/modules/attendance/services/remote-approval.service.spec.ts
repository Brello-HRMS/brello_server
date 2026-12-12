import { ConflictException, NotFoundException } from '@nestjs/common';
import { ApprovalStatus } from '../enums/approval-status.enum';
import { AttendanceStatus } from '../enums/attendance-status.enum';
import { RemoteApprovalService } from './remote-approval.service';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const admin: LoggedInUser = {
  userId: 'u-admin',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-admin',
  isPlatformAdmin: false,
};

describe('RemoteApprovalService', () => {
  let approvalRepo: any;
  let recordRepo: any;
  let sessionRepo: any;
  let ruleResolver: any;
  let notificationService: any;
  let service: RemoteApprovalService;

  beforeEach(() => {
    approvalRepo = {
      listPending: jest.fn().mockResolvedValue({ rows: [], total: 0 }),
      findByRecord: jest.fn(),
      update: jest.fn().mockResolvedValue(undefined),
    };
    recordRepo = {
      findById: jest.fn(),
      update: jest.fn().mockResolvedValue(undefined),
    };
    sessionRepo = {};
    ruleResolver = {
      resolveForEmployee: jest.fn().mockResolvedValue({
        rule: { full_day_hours: 8, half_day_hours: 4, overtime_after_hours: 9 },
        shift: {
          start_time: '09:00',
          end_time: '18:00',
          late_grace_minutes: 15,
        },
      }),
    };
    notificationService = {
      broadcastAllChannels: jest.fn().mockResolvedValue(undefined),
      getFrontendUrl: jest.fn(() => 'http://localhost:5173'),
    };

    service = new RemoteApprovalService(
      approvalRepo,
      recordRepo,
      sessionRepo,
      ruleResolver,
      notificationService,
    );
  });

  it('approves pending remote request, recomputes final attendance status, and notifies employee', async () => {
    approvalRepo.findByRecord.mockResolvedValueOnce({
      id: 'app-1',
      approval_status: ApprovalStatus.PENDING,
    });
    recordRepo.findById.mockResolvedValueOnce({
      id: 'rec-1',
      employee_id: 'u-emp',
      date: '2026-12-03',
      first_check_in_at: new Date(2026, 11, 3, 9, 5),
      worked_minutes: 500,
    });

    const res = await service.approve(admin, 'rec-1');
    expect(res).toEqual({
      attendance_status: AttendanceStatus.PRESENT,
      approval_status: ApprovalStatus.APPROVED,
    });
    expect(approvalRepo.update).toHaveBeenCalledWith(
      'app-1',
      expect.objectContaining({ approval_status: ApprovalStatus.APPROVED }),
    );
    expect(recordRepo.update).toHaveBeenCalledWith(
      'rec-1',
      expect.objectContaining({ attendance_status: AttendanceStatus.PRESENT }),
    );
    expect(notificationService.broadcastAllChannels).toHaveBeenCalled();
  });

  it('rejects pending remote request by marking attendance ABSENT and rejects non-pending reviews', async () => {
    approvalRepo.findByRecord.mockResolvedValueOnce(null);
    await expect(service.approve(admin, 'missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    approvalRepo.findByRecord.mockResolvedValueOnce({
      id: 'app-1',
      approval_status: ApprovalStatus.APPROVED,
    });
    await expect(service.approve(admin, 'rec-1')).rejects.toBeInstanceOf(
      ConflictException,
    );

    approvalRepo.findByRecord.mockResolvedValueOnce({
      id: 'app-2',
      approval_status: ApprovalStatus.PENDING,
    });
    recordRepo.findById.mockResolvedValueOnce({
      id: 'rec-2',
      employee_id: 'u-emp',
      date: '2026-12-03',
    });
    const rej = await service.reject(admin, 'rec-2', {
      reason: 'Unapproved WFH',
    });
    expect(rej).toEqual({
      attendance_status: AttendanceStatus.ABSENT,
      approval_status: ApprovalStatus.REJECTED,
    });
  });
});
