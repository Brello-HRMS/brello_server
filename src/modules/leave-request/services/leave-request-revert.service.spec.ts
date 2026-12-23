import {
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { LeaveRequestService } from './leave-request.service';
import { LeaveRequestStatus } from '../enums';
import { LeaveBalance } from '../../leave-balance/entities/leave-balance.entity';
import { LeaveRequest } from '../entities/leave-request.entity';
import { LedgerDirection, LedgerEntryType } from '../../leave-balance/enums';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const approver: LoggedInUser = {
  userId: 'mgr-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('LeaveRequestService.revertDecision (undo)', () => {
  let manager: any;
  let requestRepo: any;
  let historyRepo: any;
  let balanceService: any;
  let materialization: any;
  let service: LeaveRequestService;
  let balance: any;

  const baseRequest = () => ({
    id: 'lr-1',
    organization_id: 'org-1',
    employee_id: 'emp-1',
    leave_type: { id: 'lt-1', code: 'CL', name: 'Casual' },
    leave_year: 2026,
    from_date: '2026-12-28',
    to_date: '2026-12-29',
    total_days: '2.00',
  });

  beforeEach(() => {
    balance = {
      id: 'bal-1',
      accrued_days: '10',
      carry_forward: '0',
      adjustment: '0',
      used_days: '2.00',
      pending_days: '0.00',
    };
    manager = {
      update: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn(async () => ({ ...balance })),
    };
    requestRepo = { lockById: jest.fn() };
    historyRepo = { append: jest.fn().mockResolvedValue(undefined) };
    balanceService = {
      ensureBalanceForRequest: jest.fn(async () => balance),
      writeLedger: jest.fn().mockResolvedValue(undefined),
      computeAvailable: jest.fn(
        (b: any) =>
          Number(b.accrued_days) +
          Number(b.carry_forward) +
          Number(b.adjustment) -
          Number(b.used_days) -
          Number(b.pending_days),
      ),
    };
    materialization = {
      reverseLeaveSync: jest.fn().mockResolvedValue(undefined),
    };
    const dataSource = {
      transaction: jest.fn(async (fn: any) => fn(manager)),
      getRepository: jest.fn(),
    };
    service = new LeaveRequestService(
      { setPreValue: jest.fn() } as any,
      dataSource as any,
      requestRepo,
      historyRepo,
      balanceService,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      materialization,
      {} as any,
    );
    jest
      .spyOn(service as any, 'assertPayrollUnlockedForRange')
      .mockResolvedValue(undefined);
  });

  it('moves an approval back to pending: used −= days, pending += days, release + hold ledger, attendance reverted', async () => {
    requestRepo.lockById.mockResolvedValue({
      ...baseRequest(),
      request_status: LeaveRequestStatus.APPROVED,
      approved_by: 'mgr-1',
      approved_at: new Date(Date.now() - 30_000),
    });

    const res = await service.revertDecision(approver, 'lr-1');

    expect(res).toEqual({
      id: 'lr-1',
      status: LeaveRequestStatus.PENDING,
      reverted_from: LeaveRequestStatus.APPROVED,
    });
    expect(manager.update).toHaveBeenCalledWith(LeaveBalance, 'bal-1', {
      pending_days: '2.00',
      used_days: '0.00',
      modified_by: 'mgr-1',
    });
    expect(manager.update).toHaveBeenCalledWith(
      LeaveRequest,
      'lr-1',
      expect.objectContaining({
        request_status: LeaveRequestStatus.PENDING,
        approved_by: null,
        approved_at: null,
        balance_snapshot_at_approval: null,
      }),
    );
    const ledgerTypes = balanceService.writeLedger.mock.calls.map(
      (c: any[]) => [c[3], c[4], c[5]],
    );
    expect(ledgerTypes).toEqual([
      [LedgerEntryType.REQUEST_RELEASE, LedgerDirection.CREDIT, 2],
      [LedgerEntryType.REQUEST_HOLD, LedgerDirection.DEBIT, 2],
    ]);
    expect(historyRepo.append).toHaveBeenCalledWith(
      expect.objectContaining({
        from_status: LeaveRequestStatus.APPROVED,
        to_status: LeaveRequestStatus.PENDING,
      }),
      manager,
    );
    expect(materialization.reverseLeaveSync).toHaveBeenCalledWith('lr-1');
  });

  it('moves a rejection back to pending and holds the days again', async () => {
    balance.used_days = '0.00';
    requestRepo.lockById.mockResolvedValue({
      ...baseRequest(),
      request_status: LeaveRequestStatus.REJECTED,
      rejected_by: 'mgr-1',
      rejected_at: new Date(),
    });

    await service.revertDecision(approver, 'lr-1');

    expect(manager.update).toHaveBeenCalledWith(LeaveBalance, 'bal-1', {
      pending_days: '2.00',
      used_days: '0.00',
      modified_by: 'mgr-1',
    });
    expect(balanceService.writeLedger).toHaveBeenCalledTimes(1);
    expect(balanceService.writeLedger.mock.calls[0][3]).toBe(
      LedgerEntryType.REQUEST_HOLD,
    );
    expect(materialization.reverseLeaveSync).not.toHaveBeenCalled();
  });

  it('refuses undo by someone else, after the window, from other states, or when it would overdraw', async () => {
    requestRepo.lockById.mockResolvedValueOnce({
      ...baseRequest(),
      request_status: LeaveRequestStatus.APPROVED,
      approved_by: 'someone-else',
      approved_at: new Date(),
    });
    await expect(
      service.revertDecision(approver, 'lr-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);

    requestRepo.lockById.mockResolvedValueOnce({
      ...baseRequest(),
      request_status: LeaveRequestStatus.APPROVED,
      approved_by: 'mgr-1',
      approved_at: new Date(Date.now() - 3 * 60_000),
    });
    await expect(service.revertDecision(approver, 'lr-1')).rejects.toThrow(
      /UNDO_WINDOW_EXPIRED/,
    );

    requestRepo.lockById.mockResolvedValueOnce({
      ...baseRequest(),
      request_status: LeaveRequestStatus.CANCELLED,
    });
    await expect(
      service.revertDecision(approver, 'lr-1'),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    balance.accrued_days = '1';
    balance.used_days = '0';
    requestRepo.lockById.mockResolvedValueOnce({
      ...baseRequest(),
      request_status: LeaveRequestStatus.REJECTED,
      rejected_by: 'mgr-1',
      rejected_at: new Date(),
    });
    await expect(service.revertDecision(approver, 'lr-1')).rejects.toThrow(
      /INSUFFICIENT_BALANCE/,
    );

    expect(manager.update).not.toHaveBeenCalled();
  });
});
