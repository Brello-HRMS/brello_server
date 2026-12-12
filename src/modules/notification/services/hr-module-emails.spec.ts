jest.mock('uuid', () => ({ v4: () => 'uuid-mock-1' }));

import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';
import { NotificationType } from '../../../common/enums/notification-type.enum';
import { Status } from '../../../common/enums';
import { EmployeeService } from '../../user/services/employee.service';
import { UserService } from '../../user/services/user.service';
import { EmployeeStatus } from '../../user/enums/user.enum';
import { LeaveBalanceService } from '../../leave-balance/services/leave-balance.service';
import { LedgerDirection } from '../../leave-balance/enums';
import { ReimbursementService } from '../../reimbursement/services/reimbursement.service';
import { AdminReimbursementService } from '../../reimbursement/services/admin-reimbursement.service';
import { ReimbursementStatus } from '../../reimbursement/enums/reimbursement.enum';
import { CorrectionRequestService } from '../../attendance/services/correction-request.service';
import { RemoteApprovalService } from '../../attendance/services/remote-approval.service';
import { AutoCheckoutService } from '../../attendance/services/auto-checkout.service';
import { CorrectionStatus } from '../../attendance/enums/correction-status.enum';
import { ApprovalStatus } from '../../attendance/enums/approval-status.enum';
import { AttendanceStatus } from '../../attendance/enums/attendance-status.enum';
import { LeaveRequestService } from '../../leave-request/services/leave-request.service';
import { LeaveRequestStatus } from '../../leave-request/enums';

function makeMockNotificationService() {
  return {
    send: jest.fn(async () => undefined),
    broadcastAllChannels: jest.fn(async () => undefined),
    notifyManagerAndOrgAdmins: jest.fn(async () => undefined),
    resolveUserInfo: jest.fn(async (id: string) => ({
      id,
      email: 'emp@acme.com',
      organizationId: 'org-1',
      name: 'Jane Doe',
      reportsToId: 'u-mgr',
    })),
    getFrontendUrl: jest.fn(() => 'http://localhost:5173'),
  };
}

describe('HR Modules Email & Notification Integration', () => {
  describe('EmployeeService & UserService', () => {
    it('sends welcome email on activateEmployee, notifications on submitExit/cancelOffboarding/updateBasicInfo, and email change security alert', async () => {
      const notificationService = makeMockNotificationService();
      const userObj: any = {
        id: 'u-1',
        email: 'jane@acme.com',
        first_name: 'Jane',
        last_name: 'Doe',
        organization_id: 'org-1',
        enterprise_id: 'ent-1',
        user_profile_id: 'prof-1',
        reports_to_id: 'u-mgr-old',
        department_id: 'dept-1',
        status: Status.PENDING,
      };
      const mgrObj: any = {
        id: 'u-mgr-new',
        email: 'newmgr@acme.com',
        first_name: 'Bob',
        last_name: 'Smith',
        organization_id: 'org-1',
      };
      const userRepo: any = {
        findById: jest.fn(async (id: string) =>
          id === 'u-mgr-new' ? mgrObj : userObj,
        ),
        update: jest.fn(async (_id: string, patch: any) => ({
          ...userObj,
          ...patch,
        })),
        emailExists: jest.fn(async () => false),
        phoneExists: jest.fn(async () => false),
      };
      const profileRepo: any = {
        findByUserId: jest.fn(async () => ({
          id: 'prof-1',
          employee_status: EmployeeStatus.INVITED,
          notice_period: 30,
        })),
        update: jest.fn(async () => undefined),
      };
      const offboardingRepo: any = {
        save: jest.fn(async () => undefined),
        findByUserId: jest.fn(async () => ({ id: 'off-1', user_id: 'u-1' })),
        update: jest.fn(async () => undefined),
      };
      const queryRunner = {
        connect: jest.fn(async () => undefined),
        startTransaction: jest.fn(async () => undefined),
        commitTransaction: jest.fn(async () => undefined),
        rollbackTransaction: jest.fn(async () => undefined),
        release: jest.fn(async () => undefined),
        manager: { update: jest.fn(async () => undefined) },
      };
      const dataSource: any = { createQueryRunner: jest.fn(() => queryRunner) };

      const empService = new EmployeeService(
        dataSource,
        userRepo,
        profileRepo,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        offboardingRepo,
        { save: jest.fn(async () => undefined) } as any,
        { indexEmployee: jest.fn() } as any,
        { buildViewUrl: jest.fn() } as any,
        notificationService as any,
        { get: jest.fn(() => 'http://localhost:5173') } as any,
        { log: jest.fn(async () => undefined) } as any,
        { setPreValue: jest.fn() } as any,
        {} as any,
      );

      await empService.activateEmployee('u-1', 'admin-1');
      await new Promise((r) => setTimeout(r, 0));
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          event_type: NotificationEventType.EMPLOYEE_ACTIVATED,
        }),
      );

      await empService.updateBasicInfo('u-1', { reportsTo: 'u-mgr-new' });
      await new Promise((r) => setTimeout(r, 0));
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          event_type: NotificationEventType.EMPLOYEE_UPDATED,
        }),
      );
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-mgr-new',
          event_type: NotificationEventType.EMPLOYEE_UPDATED,
        }),
      );

      await empService.submitExit('u-1', {
        exitType: 'RESIGNATION' as any,
        lastWorkingDay: '2026-12-31',
        exitReason: 'Relocation',
      });
      await new Promise((r) => setTimeout(r, 0));
      expect(
        notificationService.notifyManagerAndOrgAdmins,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: 'u-1',
          event_type: NotificationEventType.EMPLOYEE_OFFBOARDING_INITIATED,
        }),
      );

      await empService.cancelOffboarding('u-1', 'admin-1');
      await new Promise((r) => setTimeout(r, 0));
      expect(
        notificationService.notifyManagerAndOrgAdmins,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: 'u-1',
          event_type: NotificationEventType.EMPLOYEE_OFFBOARDING_CANCELLED,
        }),
      );

      const userService = new UserService(
        userRepo,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        notificationService as any,
      );
      jest
        .spyOn(userService, 'findOne')
        .mockResolvedValue({ ...userObj, email: 'old@acme.com' });
      await userService.update('u-1', { email: 'new@acme.com' } as any);
      await new Promise((r) => setTimeout(r, 0));
      expect(notificationService.send).toHaveBeenCalledWith(
        expect.objectContaining({
          target_email: 'old@acme.com',
          type: NotificationType.EMAIL,
          event_type: NotificationEventType.EMPLOYEE_UPDATED,
        }),
      );
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          target_email: 'new@acme.com',
          event_type: NotificationEventType.EMPLOYEE_UPDATED,
        }),
      );
    });
  });

  describe('LeaveRequestService & LeaveBalanceService', () => {
    it('notifies manager/HR on submit & cancel, employee on approve/reject, and employee on balance adjustment', async () => {
      const notificationService = makeMockNotificationService();
      const leaveReq: any = {
        id: 'lr-1',
        employee_id: 'u-1',
        leave_type_id: 'lt-1',
        leave_year: 2026,
        from_date: '2026-12-10',
        to_date: '2026-12-11',
        total_days: '2.00',
        is_half_day: false,
        request_status: LeaveRequestStatus.PENDING,
        organization_id: 'org-1',
      };
      const managerMock: any = {
        create: jest.fn((_e: any, d: any) => ({ id: 'lr-new', ...d })),
        save: jest.fn(async (d: any) => d),
        update: jest.fn(async () => undefined),
        findOne: jest.fn(async () => leaveReq),
      };
      const dataSource: any = {
        transaction: jest.fn(async (fn: any) => fn(managerMock)),
      };
      const leaveBalance = {
        id: 'lb-1',
        employee_id: 'u-1',
        leave_type_id: 'lt-1',
        leave_year: 2026,
        allocated_days: '12.00',
        accrued_days: '12.00',
        carry_forward: '0.00',
        adjustment: '0.00',
        used_days: '0.00',
        pending_days: '2.00',
        is_unlimited: false,
        status: Status.ACTIVE,
        leave_type: { id: 'lt-1', name: 'Casual Leave' },
      };
      const balanceServiceMock: any = {
        ensureBalanceForRequest: jest.fn(async () => leaveBalance),
        computeAvailable: jest.fn(() => 10),
        writeLedger: jest.fn(async () => undefined),
      };
      const requestRepoMock: any = {
        lockById: jest.fn(async () => leaveReq),
        findById: jest.fn(async () => leaveReq),
      };

      const lrService = new LeaveRequestService(
        { setPreValue: jest.fn() } as any,
        dataSource,
        requestRepoMock,
        { append: jest.fn(async () => undefined) } as any,
        balanceServiceMock,
        {
          findOne: jest.fn(async () => ({
            id: 'lt-1',
            name: 'Casual Leave',
            status: Status.ACTIVE,
          })),
        } as any,
        {
          findOne: jest.fn(async () => ({
            id: 'lc-1',
            weekly_off_days: ['SAT', 'SUN'],
          })),
        } as any,
        { findOne: jest.fn(async () => null) } as any,
        {
          findOne: jest.fn(async () => ({
            id: 'u-1',
            organization_id: 'org-1',
          })),
        } as any,
        { find: jest.fn(async () => []) } as any,
        {
          syncLeaveToAttendance: jest.fn(async () => undefined),
          reverseLeaveSync: jest.fn(async () => undefined),
        } as any,
        notificationService as any,
      );

      jest.spyOn(lrService as any, 'buildContext').mockResolvedValue({
        leaveType: { id: 'lt-1', name: 'Casual Leave' },
        rules: null,
        config: {},
        breakdown: {
          calendar_days: 2,
          weekends: 0,
          holidays: 0,
          sandwich_days_added: 0,
          billable_days: 2,
        },
        totalDays: 2,
        leaveYear: 2026,
      });
      jest
        .spyOn(lrService as any, 'validateBasicShape')
        .mockReturnValue(undefined);
      jest
        .spyOn(lrService as any, 'validateForSubmit')
        .mockResolvedValue(undefined);
      jest.spyOn(lrService as any, 'holdBalance').mockResolvedValue(undefined);
      jest
        .spyOn(lrService as any, 'releasePending')
        .mockResolvedValue(undefined);

      const userCtx: any = {
        userId: 'u-1',
        organizationId: 'org-1',
        enterpriseId: 'ent-1',
      };
      await lrService.create(userCtx, {
        leave_type_id: 'lt-1',
        from_date: '2026-12-10',
        to_date: '2026-12-11',
        reason: 'Family event',
      });
      await new Promise((r) => setTimeout(r, 0));
      expect(
        notificationService.notifyManagerAndOrgAdmins,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: 'u-1',
          event_type: NotificationEventType.LEAVE_SUBMITTED,
        }),
      );

      await lrService.approve({ ...userCtx, userId: 'admin-1' }, 'lr-1', {
        comment: 'Approved!',
      });
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          event_type: NotificationEventType.LEAVE_APPROVED,
        }),
      );

      leaveReq.request_status = LeaveRequestStatus.PENDING;
      await lrService.reject({ ...userCtx, userId: 'admin-1' }, 'lr-1', {
        rejection_reason: 'Critical sprint',
      });
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          event_type: NotificationEventType.LEAVE_REJECTED,
        }),
      );

      leaveReq.request_status = LeaveRequestStatus.PENDING;
      await lrService.cancelMine(userCtx, 'lr-1', { reason: 'Changed plans' });
      await new Promise((r) => setTimeout(r, 0));
      expect(
        notificationService.notifyManagerAndOrgAdmins,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: 'u-1',
          event_type: NotificationEventType.LEAVE_CANCELLED,
        }),
      );

      const lbService = new LeaveBalanceService(
        { setPreValue: jest.fn() } as any,
        dataSource,
        {
          findById: jest.fn(async () => leaveBalance),
          lockOneByCompositeKey: jest.fn(async () => leaveBalance),
        } as any,
        { append: jest.fn(async () => ({ id: 'led-1' })) } as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        notificationService as any,
      );
      await lbService.adjustBalance({ ...userCtx, userId: 'admin-1' }, 'lb-1', {
        direction: LedgerDirection.CREDIT,
        days: 2,
        reason: 'Comp off credit',
      });
      await new Promise((r) => setTimeout(r, 0));
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          event_type: NotificationEventType.LEAVE_BALANCE_ADJUSTED,
        }),
      );
    });
  });

  describe('ReimbursementService & AdminReimbursementService', () => {
    it('notifies manager/HR on claim creation and employee on approve/reject/paid', async () => {
      const notificationService = makeMockNotificationService();
      const reimb = {
        id: 'reimb-1',
        employee_id: 'u-1',
        organization_id: 'org-1',
        title: 'Client Lunch',
        amount: 1450,
        expense_date: new Date('2026-11-28'),
        reimb_status: ReimbursementStatus.PENDING,
        is_paid: false,
      };
      const reimbRepo: any = {
        createWithAttachments: jest.fn(async () => reimb),
        findById: jest.fn(async () => reimb),
        updateStatus: jest.fn(async (_r: any, st: any) => ({
          ...reimb,
          reimb_status: st,
        })),
        markPaid: jest.fn(async () => ({ ...reimb, is_paid: true })),
      };
      const empReimb = new ReimbursementService(
        reimbRepo,
        { indexReimbursement: jest.fn() } as any,
        { setPreValue: jest.fn() } as any,
        {
          findBy: jest.fn(async () => [
            { id: 'doc-1', organization_id: 'org-1', employee_id: 'u-1' },
          ]),
        } as any,
        notificationService as any,
      );

      await empReimb.create('u-1', 'ent-1', 'org-1', {
        title: 'Client Lunch',
        expense_description: 'With Acme Corp',
        expense_date: '2026-11-28',
        amount: 1450,
        document_ids: ['doc-1'],
      });
      await new Promise((r) => setTimeout(r, 0));
      expect(
        notificationService.notifyManagerAndOrgAdmins,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: 'u-1',
          event_type: NotificationEventType.REIMBURSEMENT_SUBMITTED,
        }),
      );

      const adminReimb = new AdminReimbursementService(
        reimbRepo,
        {} as any,
        notificationService as any,
      );
      await adminReimb.updateStatus(
        'reimb-1',
        { status: ReimbursementStatus.APPROVED } as any,
        'admin-1',
      );
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          event_type: NotificationEventType.REIMBURSEMENT_APPROVED,
        }),
      );

      reimb.reimb_status = ReimbursementStatus.APPROVED;
      await adminReimb.markPaid('reimb-1', 'admin-1');
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          event_type: NotificationEventType.REIMBURSEMENT_PAID,
        }),
      );

      reimb.reimb_status = ReimbursementStatus.PENDING;
      await adminReimb.updateStatus(
        'reimb-1',
        {
          status: ReimbursementStatus.REJECTED,
          rejection_reason: 'Missing GST bill',
        } as any,
        'admin-1',
      );
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          event_type: NotificationEventType.REIMBURSEMENT_REJECTED,
        }),
      );
    });
  });

  describe('AttendanceService, CorrectionRequestService, RemoteApprovalService & AutoCheckoutService', () => {
    it('dispatches email-enabled notifications for auto-checkout, corrections, and remote approvals', async () => {
      const notificationService = makeMockNotificationService();
      const session = {
        id: 'sess-1',
        attendance_record_id: 'rec-1',
        employee_id: 'u-1',
        organization_id: 'org-1',
        is_auto_checkout: true,
        check_in_at: new Date('2026-11-30T03:30:00Z'),
        check_out_at: new Date('2026-11-30T14:30:00Z'),
      };
      const record = {
        id: 'rec-1',
        employee_id: 'u-1',
        organization_id: 'org-1',
        date: '2026-11-30',
        shift_id: 'sh-1',
        rule_id: 'ru-1',
        worked_minutes: 480,
      };
      const corrService = new CorrectionRequestService(
        { findOne: jest.fn(async () => session) } as any,
        {
          findPendingBySession: jest.fn(async () => null),
          create: jest.fn(async (d: any) => ({ id: 'corr-1', ...d })),
          update: jest.fn(async () => undefined),
          findById: jest.fn(async () => ({
            id: 'corr-1',
            attendance_session_id: 'sess-1',
            attendance_record_id: 'rec-1',
            employee_id: 'u-1',
            requested_check_out_at: new Date('2026-11-30T13:00:00Z'),
            approval_status: CorrectionStatus.PENDING,
          })),
        } as any,
        {
          findById: jest.fn(async () => record),
          update: jest.fn(async () => undefined),
        } as any,
        { findOneByOrg: jest.fn(async () => ({ id: 'sh-1' })) } as any,
        { findOneByOrg: jest.fn(async () => ({ id: 'ru-1' })) } as any,
        {
          applyCheckout: jest.fn(async () => ({
            attendance_status: AttendanceStatus.PRESENT,
          })),
        } as any,
        notificationService as any,
      );

      await corrService.submit(
        {
          userId: 'u-1',
          organizationId: 'org-1',
          enterpriseId: 'ent-1',
        } as any,
        {
          attendance_session_id: 'sess-1',
          requested_check_out_at: '2026-11-30T13:00:00Z',
          employee_reason: 'Forgot to tap out',
        },
      );
      await new Promise((r) => setTimeout(r, 0));
      expect(
        notificationService.notifyManagerAndOrgAdmins,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: 'u-1',
          event_type: NotificationEventType.ATTENDANCE_CORRECTION_SUBMITTED,
        }),
      );

      await corrService.approve(
        { userId: 'admin-1', organizationId: 'org-1' } as any,
        'corr-1',
      );
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          event_type: NotificationEventType.ATTENDANCE_CORRECTION_APPROVED,
        }),
      );

      await corrService.reject(
        { userId: 'admin-1', organizationId: 'org-1' } as any,
        'corr-1',
        { reviewer_notes: 'Gate log disagrees' },
      );
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          event_type: NotificationEventType.ATTENDANCE_CORRECTION_REJECTED,
        }),
      );

      const remoteService = new RemoteApprovalService(
        {
          findByRecord: jest.fn(async () => ({
            id: 'rem-1',
            attendance_record_id: 'rec-1',
            employee_id: 'u-1',
            approval_status: ApprovalStatus.PENDING,
          })),
          update: jest.fn(async () => undefined),
        } as any,
        {
          findById: jest.fn(async () => record),
          update: jest.fn(async () => undefined),
        } as any,
        {} as any,
        {
          resolveForEmployee: jest.fn(async () => ({
            rule: {
              full_day_hours: 8,
              half_day_hours: 4,
              late_count_as_half_day: false,
            },
            shift: { start_time: '09:00', grace_minutes: 15 },
          })),
        } as any,
        notificationService as any,
      );
      await remoteService.approve(
        { userId: 'admin-1', organizationId: 'org-1' } as any,
        'rec-1',
      );
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          event_type: NotificationEventType.ATTENDANCE_REMOTE_APPROVED,
        }),
      );

      const autoCheckout = new AutoCheckoutService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        { log: jest.fn(async () => undefined) } as any,
        {} as any,
        notificationService as any,
      );
      await (autoCheckout as any).notifyEmployee(
        session,
        '2026-11-30',
        new Date('2026-11-30T14:30:00Z'),
      );
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          event_type: NotificationEventType.ATTENDANCE_AUTO_CHECKOUT,
        }),
      );
    });
  });
});
