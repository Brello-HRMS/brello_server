import { ConflictException } from '@nestjs/common';
import { DataSource, LessThanOrEqual, MoreThanOrEqual } from 'typeorm';
import { PayrollRun } from '../../payroll/entities/payroll-run.entity';
import { PayrollRunStatus } from '../../payroll/enums/payroll.enum';
import { PayrollSetting } from '../../payroll/entities/payroll-setting.entity';
import {
  resolveAttendanceWindowEnd,
  toPayrollDateStr,
} from '../../payroll/utils/payroll-attendance.util';
import { AttendanceRule } from '../entities/attendance-rule.entity';
import { Shift } from '../entities/shift.entity';
import { WeeklyOff } from '../entities/weekly-off.entity';
import { AttendanceStatus } from '../enums/attendance-status.enum';
import { DayOfWeek } from '../enums/day-of-week.enum';
import { SaturdayRule } from '../enums/saturday-rule.enum';

const EARTH_RADIUS_METERS = 6_371_000;

export function haversineDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_METERS * c;
}

export function todayLocalDate(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatHmm(totalMinutes: number): string {
  const h = Math.floor(Math.max(0, totalMinutes) / 60);
  const m = Math.max(0, totalMinutes) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatTime12(date: Date | null | undefined): string | null {
  if (!date) return null;
  const h = date.getHours();
  const m = date.getMinutes();
  const period = h >= 12 ? 'PM' : 'AM';
  const hour12 = ((h + 11) % 12) + 1;
  return `${String(hour12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${period}`;
}

export function timeToMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

export function diffMinutes(
  start: Date | string | null | undefined,
  end: Date | string | null | undefined,
): number {
  if (!start || !end) return 0;
  const dStart = new Date(start);
  const dEnd = new Date(end);
  if (isNaN(dStart.getTime()) || isNaN(dEnd.getTime())) return 0;
  return Math.max(0, Math.round((dEnd.getTime() - dStart.getTime()) / 60000));
}

export function isCheckInLate(
  checkInAt: Date,
  shift: Shift,
): { isLate: boolean; lateMinutes: number } {
  const shiftStart = timeToMinutes(shift.start_time);
  const shiftEnd = shift.end_time ? timeToMinutes(shift.end_time) : shiftStart;
  const grace = shift.late_grace_minutes ?? 0;
  let checkInMinutes = checkInAt.getHours() * 60 + checkInAt.getMinutes();

  // For cross-midnight night shifts (e.g. 22:00 -> 06:00), post-midnight check-ins
  // prior to the daytime midpoint belong to the shift that began the previous evening.
  if (shift.is_night_shift && shiftEnd <= shiftStart) {
    const dayMidpoint = (shiftStart + shiftEnd) / 2;
    if (checkInMinutes < dayMidpoint) {
      checkInMinutes += 24 * 60;
    }
  }

  const lateBy = checkInMinutes - (shiftStart + grace);
  return {
    isLate: lateBy > 0,
    lateMinutes: Math.max(0, lateBy),
  };
}

/**
 * Resolves the logical shift calendar date (YYYY-MM-DD) for a timestamp.
 * Cross-midnight night-shift check-ins occurring after midnight belong to the
 * previous calendar date on which the shift started.
 */
export function resolveShiftDate(
  at: Date,
  shift?: Pick<Shift, 'start_time' | 'end_time' | 'is_night_shift'> | null,
): string {
  if (shift?.is_night_shift) {
    const shiftStart = timeToMinutes(shift.start_time);
    const shiftEnd = timeToMinutes(shift.end_time);
    if (shiftEnd <= shiftStart) {
      const minutes = at.getHours() * 60 + at.getMinutes();
      const dayMidpoint = (shiftStart + shiftEnd) / 2;
      if (minutes < dayMidpoint) {
        const prev = new Date(at);
        prev.setDate(prev.getDate() - 1);
        return todayLocalDate(prev);
      }
    }
  }
  return todayLocalDate(at);
}

/**
 * Combines a YYYY-MM-DD date and HH:mm time, optionally rolling check-out
 * forward by 1 day for cross-midnight shifts.
 */
export function combineDateTime(
  date: string,
  time: string,
  nextDay = false,
): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const dt = new Date(y, (m ?? 1) - 1, d, hh ?? 0, mm ?? 0, 0, 0);
  if (nextDay) {
    dt.setDate(dt.getDate() + 1);
  }
  return dt;
}

/**
 * Checks if the organization has a locked payroll run covering `dateStr`.
 * Gracefully no-ops in lightweight unit tests where DataSource has no repo stub.
 *
 * A lock protects only attendance that payroll could have consumed: from the
 * period start up to the earlier of the attendance cut-off (payroll setting)
 * and the day the run was locked. Days after that did not exist in the run, so
 * employees can still clock in for them (e.g. payroll locked on the 26th with
 * the month ending on the 31st).
 */
export async function assertPayrollUnlocked(
  dataSource: DataSource | undefined | null,
  organizationId: string,
  dateStr: string,
): Promise<void> {
  const repo = dataSource?.getRepository?.(PayrollRun);
  if (!repo || typeof repo.findOne !== 'function') return;

  const lockedRun = await repo.findOne({
    where: {
      organization_id: organizationId,
      run_status: PayrollRunStatus.LOCKED,
      pay_period_from: LessThanOrEqual(dateStr as unknown as Date),
      pay_period_to: MoreThanOrEqual(dateStr as unknown as Date),
    },
  });
  if (!lockedRun) return;

  // Without a period end we cannot tell which days the lock covers: block.
  if (lockedRun.pay_period_to) {
    const settingRepo = dataSource?.getRepository?.(PayrollSetting);
    const setting =
      settingRepo && typeof settingRepo.findOne === 'function'
        ? await settingRepo.findOne({
            where: { organization_id: organizationId },
          })
        : null;
    let protectedUntil = resolveAttendanceWindowEnd(lockedRun, setting ?? null);
    if (lockedRun.locked_at) {
      const lockedOn = toPayrollDateStr(lockedRun.locked_at);
      if (lockedOn < protectedUntil) protectedUntil = lockedOn;
    }
    if (dateStr > protectedUntil) return;
  }

  throw new ConflictException(
    `Attendance for ${dateStr} cannot be modified because payroll for this period is locked.`,
  );
}

export interface ComputedAttendance {
  worked_minutes: number;
  overtime_minutes: number;
  is_half_day: boolean;
  is_overtime: boolean;
  attendance_status: AttendanceStatus;
}

/**
 * Determine final attendance status from worked minutes and rule thresholds.
 * "Late" wins over "Present" when applicable; "Half-Day" wins when below threshold.
 */
export function computeAttendanceStatus(
  workedMinutes: number,
  rule: Pick<
    AttendanceRule,
    'full_day_hours' | 'half_day_hours' | 'overtime_after_hours'
  >,
  isLate: boolean,
): ComputedAttendance {
  const safeWorkedMinutes =
    Number.isFinite(workedMinutes) && workedMinutes > 0
      ? Math.round(workedMinutes)
      : 0;
  const fullDayMinutes = Math.max(0, Number(rule.full_day_hours) * 60 || 0);
  const rawHalfDayMinutes = Math.max(0, Number(rule.half_day_hours) * 60 || 0);
  const halfDayMinutes =
    fullDayMinutes > 0
      ? Math.min(rawHalfDayMinutes, fullDayMinutes)
      : rawHalfDayMinutes;
  const overtimeAfter =
    rule.overtime_after_hours && Number(rule.overtime_after_hours) > 0
      ? Number(rule.overtime_after_hours) * 60
      : null;

  let status: AttendanceStatus;
  let isHalfDay = false;
  if (safeWorkedMinutes <= 0) {
    status = AttendanceStatus.ABSENT;
  } else if (safeWorkedMinutes < halfDayMinutes) {
    status = AttendanceStatus.ABSENT;
  } else if (safeWorkedMinutes < fullDayMinutes) {
    status = AttendanceStatus.HALF_DAY;
    isHalfDay = true;
  } else if (isLate) {
    status = AttendanceStatus.LATE;
  } else {
    status = AttendanceStatus.PRESENT;
  }

  const overtimeMinutes =
    overtimeAfter !== null && safeWorkedMinutes > overtimeAfter
      ? safeWorkedMinutes - overtimeAfter
      : 0;

  return {
    worked_minutes: safeWorkedMinutes,
    overtime_minutes: overtimeMinutes,
    is_half_day: isHalfDay,
    is_overtime: overtimeMinutes > 0,
    attendance_status: status,
  };
}

// ─── Auto-checkout engine (auto-checkout.md) ──────────────────────────────────

/** Coerce a possibly-string/null DECIMAL column to a finite, non-negative number. */
function safeNumber(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * Resolves the absolute datetime a shift ends for a given check-in. For night
 * shifts whose end_time is on the next calendar day, rolls the date forward.
 */
export function resolveShiftEndDatetime(
  checkInAt: Date,
  shift: Pick<Shift, 'end_time' | 'is_night_shift'>,
): Date {
  const [endHour, endMin] = shift.end_time.split(':').map(Number);
  const endDate = new Date(checkInAt);
  endDate.setHours(endHour, endMin, 0, 0);

  if (shift.is_night_shift && endDate <= checkInAt) {
    endDate.setDate(endDate.getDate() + 1);
  }
  return endDate;
}

/**
 * The timestamp at which an open session should be auto-closed:
 * min(shift end + overtime grace + sync buffer, check-in + max session hours).
 * Returns the cap that fires first so OT is preserved but sessions never run away.
 */
export function resolveAutoCheckoutAt(
  checkInAt: Date,
  shift: Pick<
    Shift,
    | 'end_time'
    | 'is_night_shift'
    | 'overtime_grace_minutes'
    | 'max_session_hours'
    | 'sync_buffer_minutes'
  >,
): Date {
  const shiftEnd = resolveShiftEndDatetime(checkInAt, shift);

  const graceMinutes = safeNumber(shift.overtime_grace_minutes, 120);
  const syncBuffer = safeNumber(shift.sync_buffer_minutes, 0);
  // Never allow 0 here — that would set the duration cap to the check-in time and
  // auto-checkout would fire immediately. Default to a sane 14h cap.
  const maxRaw = safeNumber(shift.max_session_hours, 14);
  const maxSessionHours = maxRaw > 0 ? maxRaw : 14;

  const timeCap = new Date(shiftEnd);
  timeCap.setMinutes(timeCap.getMinutes() + graceMinutes + syncBuffer);

  if (timeCap <= checkInAt) {
    timeCap.setDate(timeCap.getDate() + 1);
  }

  const durationCap = new Date(checkInAt);
  durationCap.setMinutes(
    durationCap.getMinutes() + Math.round(maxSessionHours * 60),
  );

  return timeCap < durationCap ? timeCap : durationCap;
}

// ─── Daily materialization engine (attendance-daily-cron.md) ──────────────────

const DOW_INDEX_TO_ENUM: DayOfWeek[] = [
  DayOfWeek.SUNDAY,
  DayOfWeek.MONDAY,
  DayOfWeek.TUESDAY,
  DayOfWeek.WEDNESDAY,
  DayOfWeek.THURSDAY,
  DayOfWeek.FRIDAY,
  DayOfWeek.SATURDAY,
];

/** Maps a YYYY-MM-DD date string to its DayOfWeek enum (UTC, calendar-stable). */
export function dayOfWeekFromDate(dateStr: string): DayOfWeek {
  const idx = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
  return DOW_INDEX_TO_ENUM[idx];
}

/** Ordinal week of the month for a date (1 for days 1–7, 2 for 8–14, …). */
export function getWeekOfMonth(dateStr: string): number {
  const day = new Date(`${dateStr}T00:00:00Z`).getUTCDate();
  return Math.floor((day - 1) / 7) + 1;
}

/** Yesterday's local date as YYYY-MM-DD (the day the 1 AM job materializes). */
export function getYesterdayLocalDate(now: Date = new Date()): string {
  const d = new Date(now);
  d.setDate(d.getDate() - 1);
  return todayLocalDate(d);
}

/**
 * Whether a date is a scheduled weekly-off under a WeeklyOff config, honoring
 * the Saturday rule (all/odd/even/custom weeks). Mirrors the entity semantics.
 */
export function isWeeklyOffDay(dateStr: string, weeklyOff: WeeklyOff): boolean {
  const dow = dayOfWeekFromDate(dateStr);
  const days = weeklyOff.days ?? [];

  // Fixed off-days other than Saturday (Saturday is governed by saturday_rule).
  if (dow !== DayOfWeek.SATURDAY && days.includes(dow)) return true;

  if (dow === DayOfWeek.SATURDAY) {
    const weekNum = getWeekOfMonth(dateStr);
    switch (weeklyOff.saturday_rule) {
      case SaturdayRule.ALL_OFF:
        return true;
      case SaturdayRule.ALL_WORKING:
        return false;
      case SaturdayRule.ODD_OFF:
        return weekNum % 2 === 1; // 1st, 3rd, 5th
      case SaturdayRule.EVEN_OFF:
        return weekNum % 2 === 0; // 2nd, 4th
      case SaturdayRule.CUSTOM:
        return weeklyOff.saturday_off_weeks?.includes(weekNum) ?? false;
      default:
        // No explicit rule: fall back to whether SATURDAY is in the days list.
        return (weeklyOff.days ?? []).includes(DayOfWeek.SATURDAY);
    }
  }

  return false;
}
