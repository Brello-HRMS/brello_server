import { NotFoundException } from '@nestjs/common';
import { seedDefaultAttendancePolicy } from '../seed/default-attendance-policy';
import { AttendanceRule } from '../entities/attendance-rule.entity';
import { Shift } from '../entities/shift.entity';
import { WeeklyOff } from '../entities/weekly-off.entity';
import { DayOfWeek } from '../enums/day-of-week.enum';
import { SaturdayRule } from '../enums/saturday-rule.enum';
import { AssignmentType } from '../enums/assignment-type.enum';
import { RuleAssignmentRepository } from '../repositories/rule-assignment.repository';
import { RuleAssignmentService } from './rule-assignment.service';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

describe('seedDefaultAttendancePolicy', () => {
  const makeManager = (ruleCount = 0, existing: Record<string, any> = {}) => {
    let n = 0;
    return {
      count: jest.fn().mockResolvedValue(ruleCount),
      findOne: jest.fn(async (entity: unknown) =>
        entity === Shift
          ? (existing.shift ?? null)
          : entity === WeeklyOff
            ? (existing.weeklyOff ?? null)
            : null,
      ),
      create: jest.fn((entity: unknown, data: any) => ({
        __e: entity,
        ...data,
      })),
      save: jest.fn(async (d: any) => ({ id: `id-${++n}`, ...d })),
    };
  };

  it('creates a 9–6 shift, Sat/Sun off and a default rule combining them', async () => {
    const manager = makeManager();
    const res = await seedDefaultAttendancePolicy(manager as any, {
      organizationId: 'org-1',
      enterpriseId: 'ent-1',
      modifiedBy: 'u-1',
    });

    expect(res).toEqual({
      seeded: true,
      shiftId: 'id-1',
      weeklyOffId: 'id-2',
      ruleId: 'id-3',
    });
    const [shift, weeklyOff, rule] = manager.save.mock.calls.map((c) => c[0]);
    expect(shift).toMatchObject({
      __e: Shift,
      start_time: '09:00',
      end_time: '18:00',
      organization_id: 'org-1',
    });
    expect(weeklyOff).toMatchObject({
      __e: WeeklyOff,
      days: [DayOfWeek.SATURDAY, DayOfWeek.SUNDAY],
      saturday_rule: SaturdayRule.ALL_OFF,
    });
    expect(rule).toMatchObject({
      __e: AttendanceRule,
      shift_id: 'id-1',
      weekly_off_id: 'id-2',
      is_default: true,
      organization_id: 'org-1',
    });
  });

  it('is idempotent: skips orgs that already have a rule and reuses named shift/weekly off', async () => {
    const withRules = makeManager(2);
    await expect(
      seedDefaultAttendancePolicy(withRules as any, {
        organizationId: 'org-1',
        enterpriseId: 'ent-1',
      }),
    ).resolves.toEqual({ seeded: false, reason: 'org-has-rules' });
    expect(withRules.save).not.toHaveBeenCalled();

    const reuse = makeManager(0, {
      shift: { id: 'sh-old' },
      weeklyOff: { id: 'wo-old' },
    });
    const res = await seedDefaultAttendancePolicy(reuse as any, {
      organizationId: 'org-1',
      enterpriseId: null,
    });
    expect(reuse.save).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({
      seeded: true,
      shiftId: 'sh-old',
      weeklyOffId: 'wo-old',
    });
  });
});

describe('RuleAssignmentRepository — org default fallback & unassign', () => {
  const build = (found: Record<string, any> = {}, defaultRule: any = null) => {
    const qb: any = {
      update: jest.fn(() => qb),
      set: jest.fn(() => qb),
      where: jest.fn(() => qb),
      andWhere: jest.fn(() => qb),
      execute: jest.fn().mockResolvedValue({ affected: 2 }),
    };
    const typeormRepo = {
      findOne: jest.fn(
        async ({ where }: any) =>
          found[`${where.assignment_type}:${where.target_id}`] ?? null,
      ),
      createQueryBuilder: jest.fn(() => qb),
      manager: { findOne: jest.fn().mockResolvedValue(defaultRule) },
    };
    return {
      repo: new RuleAssignmentRepository(typeormRepo as any),
      typeormRepo,
      qb,
    };
  };

  it('prefers employee, then department, then the org default rule', async () => {
    const { repo } = build(
      {
        'EMPLOYEE:e1': { rule_id: 'r-emp' },
        'DEPARTMENT:d1': { rule_id: 'r-dept' },
      },
      { id: 'r-default' },
    );
    expect(
      (await repo.findEffectiveRuleForEmployee('org', 'e1', 'd1'))?.rule_id,
    ).toBe('r-emp');
    expect(
      (await repo.findEffectiveRuleForEmployee('org', 'e2', 'd1'))?.rule_id,
    ).toBe('r-dept');
    const fallback = await repo.findEffectiveRuleForEmployee('org', 'e2', 'd2');
    expect(fallback).toMatchObject({
      rule_id: 'r-default',
      is_org_default: true,
    });
  });

  it('returns null when nothing applies', async () => {
    const { repo } = build({}, null);
    await expect(
      repo.findEffectiveRuleForEmployee('org', 'e1'),
    ).resolves.toBeNull();
  });

  it('bulkUnassign only clears rows that point at the given rule', async () => {
    const { repo, qb } = build();
    const removed = await repo.bulkUnassign(
      'rule-1',
      'org-1',
      AssignmentType.EMPLOYEE,
      ['e1', 'e2'],
      'admin',
    );
    expect(removed).toBe(2);
    expect(qb.andWhere).toHaveBeenCalledWith('rule_id = :ruleId', {
      ruleId: 'rule-1',
    });
    expect(qb.andWhere).toHaveBeenCalledWith('target_id IN (:...ids)', {
      ids: ['e1', 'e2'],
    });
  });
});

describe('RuleAssignmentService.unassign*', () => {
  const user: LoggedInUser = {
    userId: 'admin',
    enterpriseId: 'ent',
    organizationId: 'org',
    appId: 'app',
    isPlatformAdmin: false,
  };

  it('removes departments / employees from an existing rule', async () => {
    const assignmentRepo = { bulkUnassign: jest.fn().mockResolvedValue(1) };
    const ruleRepo = { findOneByOrg: jest.fn().mockResolvedValue({ id: 'r' }) };
    const svc = new RuleAssignmentService(
      assignmentRepo as any,
      ruleRepo as any,
    );
    await expect(
      svc.unassignDepartments(user, 'r', { department_ids: ['d1'] }),
    ).resolves.toEqual({ removed: 1 });
    expect(assignmentRepo.bulkUnassign).toHaveBeenCalledWith(
      'r',
      'org',
      AssignmentType.DEPARTMENT,
      ['d1'],
      'admin',
    );
    await svc.unassignEmployees(user, 'r', { employee_ids: ['e1'] });
    expect(assignmentRepo.bulkUnassign).toHaveBeenLastCalledWith(
      'r',
      'org',
      AssignmentType.EMPLOYEE,
      ['e1'],
      'admin',
    );

    ruleRepo.findOneByOrg.mockResolvedValueOnce(null);
    await expect(
      svc.unassignEmployees(user, 'missing', { employee_ids: ['e1'] }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
