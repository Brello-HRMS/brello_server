import { BadRequestException, ConflictException } from '@nestjs/common';
import { PayrollCalculateService } from './payroll-calculate.service';
import { PayrollRunStatus } from '../enums/payroll.enum';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'u1',
  enterpriseId: 'ent1',
  organizationId: 'org1',
  appId: 'app1',
  isPlatformAdmin: false,
};

const processed = {
  run_id: 'run1',
  queued: false,
  total: 2,
  processed: 2,
  errors: 0,
  totals: {},
};

describe('PayrollCalculateService', () => {
  let runService: any;
  let preparation: any;
  let processing: any;
  let service: PayrollCalculateService;

  beforeEach(() => {
    runService = { getRun: jest.fn() };
    preparation = {
      prepare: jest.fn().mockResolvedValue({
        run_id: 'run1',
        total_employees: 2,
        pending: 2,
        errors: 0,
        warnings: [],
      }),
    };
    processing = {
      assertNoPendingCorrections: jest.fn().mockResolvedValue(undefined),
      process: jest.fn().mockResolvedValue(processed),
    };
    service = new PayrollCalculateService(runService, preparation, processing);
  });

  it('prepares a draft run, then processes it', async () => {
    runService.getRun.mockResolvedValue({
      id: 'run1',
      run_status: PayrollRunStatus.DRAFT,
    });

    const res = await service.calculate(user, 'run1');

    expect(preparation.prepare).toHaveBeenCalledWith(user, 'run1');
    expect(processing.process).toHaveBeenCalledWith(user, 'run1');
    expect(preparation.prepare.mock.invocationCallOrder[0]).toBeLessThan(
      processing.process.mock.invocationCallOrder[0],
    );
    expect(res.processed).toBe(2);
    expect(res.prepared?.total_employees).toBe(2);
  });

  it('only processes a run that is already calculated', async () => {
    runService.getRun.mockResolvedValue({
      id: 'run1',
      run_status: PayrollRunStatus.COMPLETED,
    });

    const res = await service.calculate(user, 'run1');

    expect(preparation.prepare).not.toHaveBeenCalled();
    expect(processing.process).toHaveBeenCalled();
    expect(res.prepared).toBeNull();
  });

  it('rejects pending corrections before preparing anything', async () => {
    runService.getRun.mockResolvedValue({
      id: 'run1',
      run_status: PayrollRunStatus.DRAFT,
    });
    processing.assertNoPendingCorrections.mockRejectedValue(
      new BadRequestException('corrections pending'),
    );

    await expect(service.calculate(user, 'run1')).rejects.toThrow(
      'corrections pending',
    );
    expect(preparation.prepare).not.toHaveBeenCalled();
    expect(processing.process).not.toHaveBeenCalled();
  });

  it('stops when the draft has no eligible employees', async () => {
    runService.getRun.mockResolvedValue({
      id: 'run1',
      run_status: PayrollRunStatus.DRAFT,
    });
    preparation.prepare.mockResolvedValue({
      run_id: 'run1',
      total_employees: 0,
      pending: 0,
      errors: 0,
      warnings: [],
    });

    await expect(service.calculate(user, 'run1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(processing.process).not.toHaveBeenCalled();
  });

  it.each([PayrollRunStatus.LOCKED, PayrollRunStatus.PROCESSING])(
    'rejects a %s run without touching it',
    async (status) => {
      runService.getRun.mockResolvedValue({ id: 'run1', run_status: status });

      await expect(service.calculate(user, 'run1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(preparation.prepare).not.toHaveBeenCalled();
      expect(processing.process).not.toHaveBeenCalled();
    },
  );
});
