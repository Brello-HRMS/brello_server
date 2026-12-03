import { Repository } from 'typeorm';
import { AttendanceCutoffType } from '../enums/payroll.enum';
import { PayrollRun } from '../entities/payroll-run.entity';
import { PayrollSetting } from '../entities/payroll-setting.entity';
import { PayrollSourceRepository } from '../repositories/payroll-source.repository';

export interface AttendancePayrollSnapshot {
  from_date: string;
  to_date: string;
  working_days: number;
  present_days: number;
  paid_leave_days: number;
  lop_days: number;
  overtime_minutes: number;
  overtime_multiplier: number;
  full_day_hours: number;
  no_data: boolean;
}

/** Normalizes a TypeORM `date` column (string or Date) to `YYYY-MM-DD`. */
export function toPayrollDateStr(value: Date | string): string {
  if (typeof value === 'string') return value.slice(0, 10);
  return value.toISOString().slice(0, 10);
}

/**
 * The last calendar day of the pay period that attendance/leave is counted for,
 * honoring PayrollSetting.attendance_cutoff_*. Defaults to the period end when
 * no setting/cutoff is configured.
 */
export function resolveAttendanceWindowEnd(
  run: Pick<PayrollRun, 'pay_period_to'>,
  setting: PayrollSetting | null,
): string {
  const periodTo = toPayrollDateStr(run.pay_period_to);
  if (!setting || setting.attendance_cutoff_value == null) return periodTo;

  const [year, month] = periodTo.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();

  let day = lastDay;
  if (setting.attendance_cutoff_type === AttendanceCutoffType.FIXED_DATE) {
    day = Math.min(setting.attendance_cutoff_value || lastDay, lastDay);
  } else if (
    setting.attendance_cutoff_type ===
    AttendanceCutoffType.DAYS_BEFORE_MONTH_END
  ) {
    day = Math.max(1, lastDay - (setting.attendance_cutoff_value || 0));
  }

  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Resolves the latest attendance + leave + overtime snapshot for one employee
 * over `[pay_period_from, attendance_cutoff_end]`. Shared between prepare(),
 * validate(), process(), and reprocessItem() so pre-payout adjustments reflect
 * any approved attendance/correction/leave changes.
 */
export async function buildAttendancePayrollSnapshot(params: {
  sourceRepo: PayrollSourceRepository;
  settingRepo?: Repository<PayrollSetting> | null;
  organizationId: string;
  enterpriseId: string;
  userId: string;
  run: Pick<PayrollRun, 'pay_period_from' | 'pay_period_to' | 'total_working_days'>;
}): Promise<AttendancePayrollSnapshot> {
  const { sourceRepo, settingRepo, organizationId, enterpriseId, userId, run } =
    params;

  const setting = settingRepo
    ? await settingRepo.findOne({
        where: {
          enterprise_id: enterpriseId,
          organization_id: organizationId,
        },
      })
    : null;

  const fromDate = toPayrollDateStr(run.pay_period_from);
  const toDate = resolveAttendanceWindowEnd(run, setting);

  const attendance = await sourceRepo.getAttendanceSummary(
    organizationId,
    userId,
    fromDate,
    toDate,
  );
  const leave = await sourceRepo.getLeaveSummary(
    organizationId,
    userId,
    fromDate,
    toDate,
  );

  const workingDays = attendance.no_data
    ? run.total_working_days
    : attendance.working_days;

  // Uncovered half-days deduct 0.5 day LOP per half-day unless compensated by
  // an approved half-day paid leave in the period.
  const halfDayShortfall = Math.max(
    0,
    (attendance.half_days ?? 0) * 0.5 - (leave.half_day_paid_leave_days ?? 0),
  );
  const lopDays =
    (attendance.absent_days ?? 0) +
    (leave.unpaid_leave_days ?? 0) +
    halfDayShortfall;

  return {
    from_date: fromDate,
    to_date: toDate,
    working_days: workingDays,
    present_days: attendance.present_days,
    paid_leave_days: leave.paid_leave_days,
    lop_days: lopDays,
    overtime_minutes: attendance.overtime_minutes ?? 0,
    overtime_multiplier: attendance.overtime_multiplier ?? 1,
    full_day_hours: attendance.full_day_hours ?? 8,
    no_data: attendance.no_data,
  };
}
