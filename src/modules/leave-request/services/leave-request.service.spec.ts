import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { LeaveRequestService } from './leave-request.service';
import { LeaveRequestStatus } from '../enums';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'emp-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('LeaveRequestService', () => {
  let auditContext: any;
  let dataSource: any;
  let requestRepo: any;
  let historyRepo: any;
  let balanceService: any;
  let notificationService: any;
  let service: LeaveRequestService;

  beforeEach(() => {
    auditContext = { setPreValue: jest.fn() };
    requestRepo = {
      findById: jest.fn(),
      hardDelete: jest.fn().mockResolvedValue(undefined),
      listOverlapping: jest.fn().mockResolvedValue([]),
    };
    historyRepo = { append: jest.fn().mockResolvedValue(undefined) };
    balanceService = {
      ensureBalanceForRequest: jest.fn(),
      writeLedger: jest.fn(),
    };
    notificationService = {
      resolveUserInfo: jest.fn().mockResolvedValue({ name: 'Asha' }),
      notifyManagerAndOrgAdmins: jest.fn().mockResolvedValue(undefined),
      broadcastAllChannels: jest.fn().mockResolvedValue(undefined),
      getFrontendUrl: jest.fn(() => 'http://localhost:5173'),
    };
    const manager = {
      create: jest.fn((_e, d) => ({ id: 'lr-1', ...d })),
      save: jest.fn(async (d) => d),
    };
    dataSource = {
      transaction: jest.fn(async (fn: any) => fn(manager)),
    };

    service = new LeaveRequestService(
      auditContext,
      dataSource,
      requestRepo,
      historyRepo,
      balanceService,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {
        materializeApprovedLeave: jest.fn(),
        revertLeaveMaterialization: jest.fn(),
      } as any,
      notificationService,
    );
  });

  it('rejects deleteDraft when leave request is not in DRAFT state and deletes DRAFT cleanly', async () => {
    requestRepo.findById.mockResolvedValueOnce({
      id: 'lr-pending',
      employee_id: 'emp-1',
      organization_id: 'org-1',
      request_status: LeaveRequestStatus.PENDING,
    });
    await expect(
      service.deleteDraft(user, 'lr-pending'),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    const draft = {
      id: 'lr-draft',
      employee_id: 'emp-1',
      organization_id: 'org-1',
      request_status: LeaveRequestStatus.DRAFT,
    };
    requestRepo.findById.mockResolvedValueOnce(draft);
    await service.deleteDraft(user, 'lr-draft');
    expect(auditContext.setPreValue).toHaveBeenCalledWith(draft);
    expect(requestRepo.hardDelete).toHaveBeenCalledWith('lr-draft');
  });

  it('validates half-day multi-day leave shapes and creates a DRAFT request when submit=false', async () => {
    jest.spyOn(service as any, 'buildContext').mockResolvedValue({
      leaveType: { id: 'lt-1', name: 'Casual Leave' },
      rules: { allow_half_day: true },
      config: { id: 'cfg-1' },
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

    await expect(
      service.create(user, {
        leave_type_id: 'lt-1',
        from_date: '2026-06-10',
        to_date: '2026-06-11',
        is_half_day: true,
        reason: 'Half day',
        submit: false,
      } as any),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    jest.spyOn(service as any, 'buildContext').mockResolvedValue({
      leaveType: { id: 'lt-1', name: 'Casual Leave' },
      rules: { allow_half_day: true },
      config: { id: 'cfg-1' },
      breakdown: {
        calendar_days: 1,
        weekends: 0,
        holidays: 0,
        sandwich_days_added: 0,
        billable_days: 1,
      },
      totalDays: 1,
      leaveYear: 2026,
    });

    const created = await service.create(user, {
      leave_type_id: 'lt-1',
      from_date: '2026-06-10',
      to_date: '2026-06-10',
      is_half_day: false,
      reason: 'Personal work',
      submit: false,
    } as any);

    expect(created.status).toBe(LeaveRequestStatus.DRAFT);
    expect(historyRepo.append).toHaveBeenCalledTimes(1);
  });

  it('blocks leave submit, approve, and cancel of approved leave during a locked payroll period, and rejects zero billable days or invalid dates', async () => {
    dataSource.getRepository = jest.fn().mockReturnValue({
      findOne: jest.fn().mockResolvedValue({ id: 'pr-locked' }),
    });

    await expect(
      (service as any).buildContext(
        user,
        'lt-1',
        'invalid-date',
        '2026-06-10',
        false,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Zero billable days on submit
    await expect(
      (service as any).validateForSubmit(
        user,
        { from_date: '2026-06-06', to_date: '2026-06-07' },
        { totalDays: 0, leaveType: { code: 'CL' } },
        undefined,
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    // Locked payroll on submit
    await expect(
      (service as any).validateForSubmit(
        user,
        { from_date: '2026-06-10', to_date: '2026-06-11' },
        { totalDays: 2, leaveType: { code: 'CL' } },
        undefined,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    // Locked payroll on approve
    requestRepo.lockById = jest.fn().mockResolvedValueOnce({
      id: 'lr-1',
      employee_id: 'emp-2',
      organization_id: 'org-1',
      request_status: LeaveRequestStatus.PENDING,
      from_date: '2026-06-10',
      to_date: '2026-06-11',
    });
    await expect(
      service.approve({ ...user, userId: 'mgr-1' }, 'lr-1', {}),
    ).rejects.toBeInstanceOf(ConflictException);

    // Locked payroll on adminCancel of an already APPROVED leave
    requestRepo.findById.mockResolvedValueOnce({
      id: 'lr-2',
      employee_id: 'emp-2',
      organization_id: 'org-1',
      request_status: LeaveRequestStatus.APPROVED,
      from_date: '2026-06-10',
      to_date: '2026-06-11',
    });
    await expect(
      service.adminCancel({ ...user, userId: 'mgr-1' }, 'lr-2', {
        reason: 'Undo',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('blocks non-admin employee from reading another employee leave request details or history', async () => {
    requestRepo.findById.mockResolvedValue({
      id: 'lr-other',
      employee_id: 'emp-other',
      organization_id: 'org-1',
    });

    await expect(
      service.getById(user, 'lr-other', true),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.getHistory(user, 'lr-other', true),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
