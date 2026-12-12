import { ConflictException, NotFoundException } from '@nestjs/common';
import { PayrollAdjustmentService } from './payroll-adjustment.service';
import { AdjustmentType, PayrollRunStatus } from '../enums/payroll.enum';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'u1',
  enterpriseId: 'ent1',
  organizationId: 'org1',
  appId: 'app1',
  isPlatformAdmin: false,
};

describe('PayrollAdjustmentService', () => {
  let adjustmentRepo: any;
  let itemRepo: any;
  let runService: any;
  let auditContext: any;
  let service: PayrollAdjustmentService;

  beforeEach(() => {
    adjustmentRepo = {
      create: jest.fn((d) => d),
      save: jest.fn((a) => ({ id: 'adj1', ...a })),
      findById: jest.fn(),
      listForUser: jest.fn(),
      remove: jest.fn(),
    };
    itemRepo = { findById: jest.fn() };
    runService = { getRun: jest.fn() };
    auditContext = { setPreValue: jest.fn() };
    service = new PayrollAdjustmentService(
      adjustmentRepo,
      itemRepo,
      runService,
      auditContext,
    );
  });

  const dto = {
    adjustment_type: AdjustmentType.BONUS,
    amount: 5000,
    reason: 'Diwali bonus',
  };

  it('adds an adjustment against the item owner and saves it', async () => {
    runService.getRun.mockResolvedValue({
      id: 'run1',
      run_status: PayrollRunStatus.DRAFT,
    });
    itemRepo.findById.mockResolvedValue({ id: 'item1', user_id: 'emp1' });

    const saved = await service.addAdjustment(user, 'run1', 'item1', dto);

    expect(adjustmentRepo.create.mock.calls[0][0].user_id).toBe('emp1');
    expect(adjustmentRepo.save).toHaveBeenCalled();
    expect(saved.id).toBe('adj1');
  });

  it('blocks adding an adjustment to a locked run', async () => {
    runService.getRun.mockResolvedValue({
      id: 'run1',
      run_status: PayrollRunStatus.LOCKED,
    });

    await expect(
      service.addAdjustment(user, 'run1', 'item1', dto),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(adjustmentRepo.save).not.toHaveBeenCalled();
  });

  it('404s when the target item does not exist', async () => {
    runService.getRun.mockResolvedValue({
      id: 'run1',
      run_status: PayrollRunStatus.DRAFT,
    });
    itemRepo.findById.mockResolvedValue(null);

    await expect(
      service.addAdjustment(user, 'run1', 'missing', dto),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lists adjustments for an existing item owner', async () => {
    itemRepo.findById.mockResolvedValue({ id: 'item1', user_id: 'emp1' });
    adjustmentRepo.listForUser.mockResolvedValue([
      { id: 'adj1', amount: 5000 },
    ]);

    const list = await service.listAdjustments(user, 'run1', 'item1');
    expect(adjustmentRepo.listForUser).toHaveBeenCalledWith('run1', 'emp1');
    expect(list).toHaveLength(1);
  });

  it('removes an adjustment and records pre-value in audit context', async () => {
    const adj = { id: 'adj1', amount: 5000 };
    runService.getRun.mockResolvedValue({
      id: 'run1',
      run_status: PayrollRunStatus.DRAFT,
    });
    adjustmentRepo.findById.mockResolvedValue(adj);

    await service.removeAdjustment(user, 'run1', 'adj1');

    expect(auditContext.setPreValue).toHaveBeenCalledWith(adj);
    expect(adjustmentRepo.remove).toHaveBeenCalledWith(adj);
  });

  it('blocks removing an adjustment from a locked run', async () => {
    runService.getRun.mockResolvedValue({
      id: 'run1',
      run_status: PayrollRunStatus.LOCKED,
    });

    await expect(
      service.removeAdjustment(user, 'run1', 'adj1'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(adjustmentRepo.remove).not.toHaveBeenCalled();
  });
});
