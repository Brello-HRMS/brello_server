import { EntityManager } from 'typeorm';
import { Status } from '../../../common/enums';
import { AttendanceRule } from '../entities/attendance-rule.entity';
import { Shift } from '../entities/shift.entity';
import { WeeklyOff } from '../entities/weekly-off.entity';
import { DayOfWeek } from '../enums/day-of-week.enum';
import { SaturdayRule } from '../enums/saturday-rule.enum';

/**
 * The attendance policy every organisation starts with, so check-in works on
 * day one with zero setup: a 09:00–18:00 "General" shift, Saturday and Sunday
 * off, combined into a rule that is the org default (applies to everyone who
 * has no employee- or department-level assignment, including new joiners).
 */
export const DEFAULT_SHIFT = {
  name: 'General',
  start_time: '09:00',
  end_time: '18:00',
  late_grace_minutes: 15,
  full_day_hours: 8,
  half_day_hours: 4,
} as const;

export const DEFAULT_WEEKLY_OFF = {
  name: 'Saturday & Sunday off',
  days: [DayOfWeek.SATURDAY, DayOfWeek.SUNDAY],
  saturday_rule: SaturdayRule.ALL_OFF,
} as const;

export const DEFAULT_RULE = {
  name: 'Standard (9 AM – 6 PM, Sat & Sun off)',
  full_day_hours: 8,
  half_day_hours: 4,
  overtime_after_hours: 9,
} as const;

export interface SeedDefaultAttendancePolicyContext {
  organizationId: string;
  enterpriseId: string | null;
  /** User recorded as modified_by (the org creator); optional for backfills. */
  modifiedBy?: string | null;
}

export type SeedDefaultAttendancePolicyResult =
  | { seeded: false; reason: 'org-has-rules' }
  | { seeded: true; shiftId: string; weeklyOffId: string; ruleId: string };

/**
 * Creates the default shift, weekly off and org-default rule for an org.
 *
 * Idempotent: does nothing if the org already has any attendance rule. A
 * shift/weekly off with the default name is reused rather than duplicated
 * (names are unique per org). Runs on the caller's EntityManager so it joins
 * the org-setup transaction.
 */
export async function seedDefaultAttendancePolicy(
  manager: EntityManager,
  ctx: SeedDefaultAttendancePolicyContext,
): Promise<SeedDefaultAttendancePolicyResult> {
  const { organizationId } = ctx;
  const enterpriseId = ctx.enterpriseId ?? undefined;
  const modifiedBy = ctx.modifiedBy ?? undefined;

  const existingRules = await manager.count(AttendanceRule, {
    where: { organization_id: organizationId, is_deleted: false },
  });
  if (existingRules > 0) return { seeded: false, reason: 'org-has-rules' };

  let shift = await manager.findOne(Shift, {
    where: {
      organization_id: organizationId,
      name: DEFAULT_SHIFT.name,
      is_deleted: false,
    },
  });
  if (!shift) {
    shift = await manager.save(
      manager.create(Shift, {
        ...DEFAULT_SHIFT,
        organization_id: organizationId,
        enterprise_id: enterpriseId,
        status: Status.ACTIVE,
        modified_by: modifiedBy,
      }),
    );
  }

  let weeklyOff = await manager.findOne(WeeklyOff, {
    where: {
      organization_id: organizationId,
      name: DEFAULT_WEEKLY_OFF.name,
      is_deleted: false,
    },
  });
  if (!weeklyOff) {
    weeklyOff = await manager.save(
      manager.create(WeeklyOff, {
        name: DEFAULT_WEEKLY_OFF.name,
        days: [...DEFAULT_WEEKLY_OFF.days],
        saturday_rule: DEFAULT_WEEKLY_OFF.saturday_rule,
        saturday_off_weeks: null,
        organization_id: organizationId,
        enterprise_id: enterpriseId,
        status: Status.ACTIVE,
        modified_by: modifiedBy,
      }),
    );
  }

  const rule = await manager.save(
    manager.create(AttendanceRule, {
      ...DEFAULT_RULE,
      shift_id: shift.id,
      weekly_off_id: weeklyOff.id,
      is_default: true,
      organization_id: organizationId,
      enterprise_id: enterpriseId,
      status: Status.ACTIVE,
      modified_by: modifiedBy,
    }),
  );

  return {
    seeded: true,
    shiftId: shift.id,
    weeklyOffId: weeklyOff.id,
    ruleId: rule.id,
  };
}
