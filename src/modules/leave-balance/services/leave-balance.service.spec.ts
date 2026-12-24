import {
  BadRequestException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { LeaveBalanceService } from './leave-balance.service';
import { LedgerDirection } from '../enums';
import { Status } from '../../../common/enums';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'admin-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('LeaveBalanceService', () => {
  let auditContext: any;
  let balanceRepo: any;
  let ledgerRepo: any;
  let dataSource: any;
  let notificationService: any;
  let service: LeaveBalanceService;

  beforeEach(() => {
    auditContext = { setPreValue: jest.fn() };
    balanceRepo = {
      findById: jest.fn(),
      lockOneByCompositeKey: jest.fn(),
    };
    ledgerRepo = {
      append: jest.fn().mockResolvedValue({ id: 'led-1' }),
    };
    const manager = { update: jest.fn().mockResolvedValue(undefined) };
    dataSource = {
      transaction: jest.fn(async (fn: any) => fn(manager)),
    };
    notificationService = {
      broadcastAllChannels: jest.fn().mockResolvedValue(undefined),
      getFrontendUrl: jest.fn(() => 'http://localhost:5173'),
    };

    service = new LeaveBalanceService(
      auditContext,
      dataSource,
      balanceRepo,
      ledgerRepo,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      notificationService,
    );
  });

  it('rejects missing, unlimited, inactive, or non-half-day balances in adjustBalance', async () => {
    balanceRepo.findById.mockResolvedValueOnce(null);
    await expect(
      service.adjustBalance(user, 'missing', {
        direction: LedgerDirection.CREDIT,
        days: 1,
        reason: 'Comp off',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    balanceRepo.findById.mockResolvedValueOnce({
      id: 'b-unlim',
      is_unlimited: true,
      status: Status.ACTIVE,
    });
    await expect(
      service.adjustBalance(user, 'b-unlim', {
        direction: LedgerDirection.CREDIT,
        days: 1,
        reason: 'Comp off',
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    balanceRepo.findById.mockResolvedValueOnce({
      id: 'b-inact',
      is_unlimited: false,
      status: Status.INACTIVE,
    });
    await expect(
      service.adjustBalance(user, 'b-inact', {
        direction: LedgerDirection.CREDIT,
        days: 1,
        reason: 'Comp off',
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    balanceRepo.findById.mockResolvedValueOnce({
      id: 'b-1',
      is_unlimited: false,
      status: Status.ACTIVE,
    });
    await expect(
      service.adjustBalance(user, 'b-1', {
        direction: LedgerDirection.CREDIT,
        days: 1.3,
        reason: 'Invalid step',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('blocks debit that yields negative balance and persists valid credit adjustments', async () => {
    const balance = {
      id: 'b-1',
      employee_id: 'emp-1',
      leave_type_id: 'lt-1',
      leave_year: 2026,
      is_unlimited: false,
      status: Status.ACTIVE,
      allocated_days: '10.00',
      accrued_days: '0.00',
      carry_forward: '0.00',
      adjustment: '0.00',
      used_days: '8.00',
      pending_days: '0.00',
      leave_type: { name: 'Casual Leave' },
    };

    balanceRepo.findById.mockResolvedValue(balance);
    balanceRepo.lockOneByCompositeKey.mockResolvedValue(balance);

    await expect(
      service.adjustBalance(user, 'b-1', {
        direction: LedgerDirection.DEBIT,
        days: 3,
        reason: 'Correction',
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    const creditRes = await service.adjustBalance(user, 'b-1', {
      direction: LedgerDirection.CREDIT,
      days: 1.5,
      reason: 'Compensatory credit',
    });

    expect(creditRes).toEqual({
      id: 'b-1',
      available_days: 3.5,
      ledger_entry_id: 'led-1',
    });
    expect(ledgerRepo.append).toHaveBeenCalled();
  });

  it('rejects non-positive adjustment days and negative/unlimited updates in updateBalance', async () => {
    balanceRepo.findById.mockResolvedValueOnce({
      id: 'b-1',
      is_unlimited: false,
      status: Status.ACTIVE,
    });
    await expect(
      service.adjustBalance(user, 'b-1', {
        direction: LedgerDirection.CREDIT,
        days: -1,
        reason: 'Invalid',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    balanceRepo.findById.mockResolvedValueOnce({
      id: 'b-unlim',
      is_unlimited: true,
    });
    await expect(
      service.updateBalance(user, 'b-unlim', {
        allocated_days: 5,
        reason: 'Bad',
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    // Employee already used 6 days; reducing allocated_days to 3 pushes available negative
    balanceRepo.findById.mockResolvedValueOnce({
      id: 'b-used',
      is_unlimited: false,
      allocated_days: '10.00',
      accrued_days: '10.00',
      carry_forward: '0.00',
      adjustment: '0.00',
      used_days: '6.00',
      pending_days: '0.00',
    });
    await expect(
      service.updateBalance(user, 'b-used', {
        allocated_days: 3,
        reason: 'Cut',
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('getBalanceForEmployee 404s for an employee outside the organisation', async () => {
    const userRepo = { exists: jest.fn().mockResolvedValue(false) };
    balanceRepo.findForEmployee = jest.fn();
    const scoped = new LeaveBalanceService(
      auditContext,
      dataSource,
      balanceRepo,
      ledgerRepo,
      {} as any,
      {} as any,
      userRepo as any,
      {} as any,
      notificationService,
    );

    await expect(
      scoped.getBalanceForEmployee(user, 'emp-unknown'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(userRepo.exists).toHaveBeenCalledWith({
      where: { id: 'emp-unknown', organization_id: 'org-1' },
    });
    expect(balanceRepo.findForEmployee).not.toHaveBeenCalled();
  });
});
