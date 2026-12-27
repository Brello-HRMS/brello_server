import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { onCacheInvalidation } from '../../../common/cache/cache-bus';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Status } from '../../../common/enums';
import { User } from '../../user/entities/user.entity';
import { AttendanceRule } from '../entities/attendance-rule.entity';
import { GeoFence } from '../entities/geo-fence.entity';
import { Shift } from '../entities/shift.entity';
import { WeeklyOff } from '../entities/weekly-off.entity';
import { TtlCache } from '../../../common/cache/ttl-cache';
import { RuleAssignmentRepository } from '../repositories/rule-assignment.repository';

export interface ResolvedRule {
  rule: AttendanceRule;
  shift: Shift;
  geoFence: GeoFence | null;
}

type CachedRule = { value: ResolvedRule } | { error: () => HttpException };

/** Cache-bus name cleared when rules, shifts, assignments or geo-fences change. */
export const ATTENDANCE_RULE_CACHE_NAME = 'attendance-rules';
const RULE_CACHE_TTL_MS = 30_000;
const RULE_CACHE_MAX_ENTRIES = 5_000;
const ruleCache = new Map<
  string,
  { expiresAt: number; value: Promise<CachedRule> }
>();

const weeklyOffCache = new TtlCache<WeeklyOff | null>(RULE_CACHE_TTL_MS);

/** Weekly-off definition by id, cached with the rules (same invalidation). */
export function getCachedWeeklyOff(
  id: string,
  load: () => Promise<WeeklyOff | null>,
): Promise<WeeklyOff | null> {
  return weeklyOffCache.get(id, load);
}

/** Drop every cached rule resolution in this process. */
export function invalidateAttendanceRuleCache(): void {
  ruleCache.clear();
  weeklyOffCache.clear();
}
onCacheInvalidation(ATTENDANCE_RULE_CACHE_NAME, invalidateAttendanceRuleCache);

@Injectable()
export class AttendanceRuleResolverService {
  constructor(
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(AttendanceRule)
    private readonly ruleRepo: Repository<AttendanceRule>,
    @InjectRepository(GeoFence)
    private readonly geoFenceRepo: Repository<GeoFence>,
    @InjectRepository(Shift)
    private readonly shiftRepo: Repository<Shift>,
    private readonly assignmentRepo: RuleAssignmentRepository,
  ) {}

  async resolveForEmployee(
    organizationId: string,
    employeeId: string,
  ): Promise<ResolvedRule> {
    const employee = await this.userRepo.findOne({
      where: { id: employeeId, organization_id: organizationId },
      select: ['id', 'department_id', 'status'],
    });
    if (!employee) {
      throw new NotFoundException('Employee not found');
    }
    if (employee.status !== undefined && employee.status !== Status.ACTIVE) {
      throw new ForbiddenException(
        'Employee account is inactive and cannot record attendance',
      );
    }

    const cached = await this.loadRuleCached(
      organizationId,
      employeeId,
      employee.department_id ?? null,
    );
    if ('error' in cached) throw cached.error();
    return cached.value;
  }

  /**
   * Rule, shift and geo-fence for an employee, cached per process for a short
   * time: every /attendance/me/* call needs them and they rarely change.
   * Errors are cached too (as factories, so each caller gets a fresh
   * exception). The employee lookup above stays uncached so status changes
   * apply at once.
   */
  private loadRuleCached(
    organizationId: string,
    employeeId: string,
    departmentId: string | null,
  ): Promise<CachedRule> {
    const key = `${organizationId}:${employeeId}:${departmentId ?? ''}`;
    const now = Date.now();
    const hit = ruleCache.get(key);
    if (hit && hit.expiresAt > now) return hit.value;

    const value = this.loadRule(organizationId, employeeId, departmentId);
    if (ruleCache.size >= RULE_CACHE_MAX_ENTRIES) {
      const oldest = ruleCache.keys().next().value;
      if (oldest !== undefined) ruleCache.delete(oldest);
    }
    ruleCache.set(key, { expiresAt: now + RULE_CACHE_TTL_MS, value });
    value.catch(() => {
      if (ruleCache.get(key)?.value === value) ruleCache.delete(key);
    });
    return value;
  }

  private async loadRule(
    organizationId: string,
    employeeId: string,
    departmentId: string | null,
  ): Promise<CachedRule> {
    try {
      return {
        value: await this.lookupRule(organizationId, employeeId, departmentId),
      };
    } catch (err) {
      if (err instanceof HttpException) {
        const response = err.getResponse();
        const status = err.getStatus();
        const ctor = err.constructor as new (r: unknown) => HttpException;
        return {
          error: () => {
            try {
              return new ctor(response);
            } catch {
              return new HttpException(response, status);
            }
          },
        };
      }
      throw err;
    }
  }

  private async lookupRule(
    organizationId: string,
    employeeId: string,
    departmentId: string | null,
  ): Promise<ResolvedRule> {
    const assignment = await this.assignmentRepo.findEffectiveRuleForEmployee(
      organizationId,
      employeeId,
      departmentId ?? undefined,
    );

    if (!assignment) {
      throw new NotFoundException(
        'No attendance rule assigned to this employee or their department',
      );
    }

    const rule = await this.ruleRepo.findOne({
      where: { id: assignment.rule_id, is_deleted: false },
    });
    if (!rule) {
      throw new NotFoundException('Assigned attendance rule not found');
    }
    if (rule.status !== undefined && rule.status !== Status.ACTIVE) {
      throw new BadRequestException('Assigned attendance rule is inactive');
    }

    const shift = await this.shiftRepo.findOne({
      where: { id: rule.shift_id, is_deleted: false },
    });
    if (!shift) {
      throw new NotFoundException(
        'Shift configured on attendance rule not found',
      );
    }
    if (shift.status !== undefined && shift.status !== Status.ACTIVE) {
      throw new BadRequestException('Assigned shift is inactive');
    }

    const geoFence = rule.require_geo_fencing
      ? await this.geoFenceRepo.findOne({
          where: { rule_id: rule.id, is_deleted: false },
        })
      : null;

    return { rule, shift, geoFence };
  }
}
