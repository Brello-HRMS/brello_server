import { ConflictException } from '@nestjs/common';
import { assertPayrollUnlocked } from './attendance-calc.util';
import { AttendanceCutoffType } from '../../payroll/enums/payroll.enum';

const run = (lockedAt: string | null) => ({
  pay_period_from: '2026-12-01',
  pay_period_to: '2026-12-31',
  locked_at: lockedAt ? new Date(lockedAt) : null,
});

const ds = (lockedRun: any, setting: any = null) =>
  ({
    getRepository: (entity: { name: string }) => ({
      findOne: jest
        .fn()
        .mockResolvedValue(entity.name === 'PayrollRun' ? lockedRun : setting),
    }),
  }) as any;

describe('assertPayrollUnlocked', () => {
  it('allows any date when no run is locked', async () => {
    await expect(
      assertPayrollUnlocked(ds(null), 'org', '2026-12-10'),
    ).resolves.toBeUndefined();
  });

  it('blocks days up to the lock day and allows later days of the period', async () => {
    const d = ds(run('2026-12-26T10:00:00Z'));
    await expect(
      assertPayrollUnlocked(d, 'org', '2026-12-26'),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      assertPayrollUnlocked(d, 'org', '2026-12-10'),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      assertPayrollUnlocked(d, 'org', '2026-12-27'),
    ).resolves.toBeUndefined();
  });

  it('allows days after the attendance cut-off even when locked later', async () => {
    const d = ds(run('2027-01-02T10:00:00Z'), {
      attendance_cutoff_type: AttendanceCutoffType.FIXED_DATE,
      attendance_cutoff_value: 25,
    });
    await expect(
      assertPayrollUnlocked(d, 'org', '2026-12-25'),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      assertPayrollUnlocked(d, 'org', '2026-12-26'),
    ).resolves.toBeUndefined();
  });

  it('blocks the whole period for a run locked after month end with no cut-off', async () => {
    const d = ds(run('2027-01-03T10:00:00Z'));
    await expect(
      assertPayrollUnlocked(d, 'org', '2026-12-31'),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
