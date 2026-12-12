import {
  computeAttendanceStatus,
  haversineDistance,
  isCheckInLate,
  isWeeklyOffDay,
  resolveAutoCheckoutAt,
  resolveShiftDate,
  resolveShiftEndDatetime,
} from './attendance-calc.util';
import { AttendanceStatus } from '../enums/attendance-status.enum';
import { DayOfWeek } from '../enums/day-of-week.enum';
import { SaturdayRule } from '../enums/saturday-rule.enum';
import { Shift } from '../entities/shift.entity';
import { WeeklyOff } from '../entities/weekly-off.entity';

describe('attendance-calc.util', () => {
  it('computes haversineDistance near zero for identical coordinates and accurate ~distance across cities', () => {
    expect(haversineDistance(12.9716, 77.5946, 12.9716, 77.5946)).toBe(0);
    const meters = haversineDistance(12.9716, 77.5946, 12.9725, 77.5946);
    expect(meters).toBeGreaterThan(95);
    expect(meters).toBeLessThan(110);
  });

  it('detects late check-in accurately for day shifts and cross-midnight night shifts', () => {
    const dayShift = {
      start_time: '09:00',
      end_time: '18:00',
      late_grace_minutes: 15,
      is_night_shift: false,
    } as Shift;

    expect(isCheckInLate(new Date(2026, 11, 3, 9, 15), dayShift).isLate).toBe(
      false,
    );
    expect(isCheckInLate(new Date(2026, 11, 3, 9, 25), dayShift)).toEqual({
      isLate: true,
      lateMinutes: 10,
    });

    const nightShift = {
      start_time: '22:00',
      end_time: '06:00',
      late_grace_minutes: 15,
      is_night_shift: true,
    } as Shift;

    // 21:50 is early -> NOT late
    expect(
      isCheckInLate(new Date(2026, 11, 2, 21, 50), nightShift).isLate,
    ).toBe(false);
    // 22:15 is within grace -> NOT late
    expect(
      isCheckInLate(new Date(2026, 11, 2, 22, 15), nightShift).isLate,
    ).toBe(false);
    // 00:15 after midnight is 120 mins after 22:15 grace -> LATE
    expect(isCheckInLate(new Date(2026, 11, 3, 0, 15), nightShift)).toEqual({
      isLate: true,
      lateMinutes: 120,
    });
  });

  it('resolves logical shift date across midnight for night shifts', () => {
    const nightShift = {
      start_time: '22:00',
      end_time: '06:00',
      is_night_shift: true,
    } as Shift;

    expect(resolveShiftDate(new Date(2026, 11, 2, 22, 10), nightShift)).toBe(
      '2026-12-02',
    );
    expect(resolveShiftDate(new Date(2026, 11, 3, 1, 30), nightShift)).toBe(
      '2026-12-02',
    );
  });

  it('computes worked attendance status across ABSENT, HALF_DAY, PRESENT, LATE, and OVERTIME', () => {
    const rule = {
      full_day_hours: 8,
      half_day_hours: 4,
      overtime_after_hours: 9,
    };

    expect(computeAttendanceStatus(0, rule, false).attendance_status).toBe(
      AttendanceStatus.ABSENT,
    );
    expect(computeAttendanceStatus(200, rule, false).attendance_status).toBe(
      AttendanceStatus.ABSENT,
    );
    expect(computeAttendanceStatus(300, rule, false)).toMatchObject({
      attendance_status: AttendanceStatus.HALF_DAY,
      is_half_day: true,
      is_overtime: false,
    });
    expect(computeAttendanceStatus(480, rule, true).attendance_status).toBe(
      AttendanceStatus.LATE,
    );
    expect(computeAttendanceStatus(600, rule, false)).toMatchObject({
      attendance_status: AttendanceStatus.PRESENT,
      is_overtime: true,
      overtime_minutes: 60,
    });
  });

  it('resolves night shift end and auto-checkout cap (timeCap vs durationCap)', () => {
    const checkIn = new Date(2026, 11, 2, 22, 0, 0);
    const endDt = resolveShiftEndDatetime(checkIn, {
      end_time: '06:00',
      is_night_shift: true,
    });
    expect(endDt.getDate()).toBe(3);
    expect(endDt.getHours()).toBe(6);

    // 06:00 + 120m OT grace = 08:00 (10h) < 14h duration cap
    const autoAt = resolveAutoCheckoutAt(checkIn, {
      end_time: '06:00',
      is_night_shift: true,
      overtime_grace_minutes: 120,
      max_session_hours: 14,
      sync_buffer_minutes: 0,
    });
    expect(autoAt.getHours()).toBe(8);

    // Tight max_session_hours (6h) wins over shift end + grace (10h)
    const cappedAt = resolveAutoCheckoutAt(checkIn, {
      end_time: '06:00',
      is_night_shift: true,
      overtime_grace_minutes: 120,
      max_session_hours: 6,
      sync_buffer_minutes: 0,
    });
    expect(cappedAt.getHours()).toBe(4);
  });

  it('evaluates weekly off Saturday rules (ALL_OFF, ODD_OFF, EVEN_OFF, CUSTOM)', () => {
    // Dec 5, 2026 = 1st Saturday; Dec 12, 2026 = 2nd Saturday
    const baseOff = { days: [DayOfWeek.SUNDAY] } as WeeklyOff;

    expect(isWeeklyOffDay('2026-12-06', baseOff)).toBe(true);
    expect(isWeeklyOffDay('2026-12-07', baseOff)).toBe(false);
    expect(
      isWeeklyOffDay('2026-12-05', {
        ...baseOff,
        saturday_rule: SaturdayRule.ODD_OFF,
      } as WeeklyOff),
    ).toBe(true);
    expect(
      isWeeklyOffDay('2026-12-12', {
        ...baseOff,
        saturday_rule: SaturdayRule.ODD_OFF,
      } as WeeklyOff),
    ).toBe(false);
    expect(
      isWeeklyOffDay('2026-12-12', {
        ...baseOff,
        saturday_rule: SaturdayRule.EVEN_OFF,
      } as WeeklyOff),
    ).toBe(true);
    expect(
      isWeeklyOffDay('2026-12-12', {
        ...baseOff,
        saturday_rule: SaturdayRule.CUSTOM,
        saturday_off_weeks: [2, 4],
      } as WeeklyOff),
    ).toBe(true);
  });

  it('guards NaN/negative workedMinutes and inverted rule hour thresholds in computeAttendanceStatus', () => {
    const rule = {
      full_day_hours: 8,
      half_day_hours: 10,
      overtime_after_hours: 9,
    };
    const neg = computeAttendanceStatus(-120, rule, false);
    expect(neg.worked_minutes).toBe(0);
    expect(neg.attendance_status).toBe(AttendanceStatus.ABSENT);

    const nan = computeAttendanceStatus(Number.NaN, rule, false);
    expect(nan.worked_minutes).toBe(0);
    expect(nan.attendance_status).toBe(AttendanceStatus.ABSENT);

    // Inverted half_day > full_day still classifies >= full_day as PRESENT cleanly
    const full = computeAttendanceStatus(480, rule, false);
    expect(full.attendance_status).toBe(AttendanceStatus.PRESENT);
  });
});
