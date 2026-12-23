import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { RuleAssignment } from '../entities/rule-assignment.entity';
import { AttendanceRule } from '../entities/attendance-rule.entity';
import { AssignmentType } from '../enums/assignment-type.enum';
import { Status } from '../../../common/enums';

/**
 * The rule that applies to an employee: a real assignment row, or (when
 * `is_org_default` is true) a stand-in built from the org's default rule.
 */
export type EffectiveRuleAssignment = Pick<RuleAssignment, 'rule_id'> &
  Partial<RuleAssignment> & { is_org_default?: boolean };

interface BulkAssignContext {
  organizationId: string;
  enterpriseId: string;
  userId: string;
}

@Injectable()
export class RuleAssignmentRepository {
  constructor(
    @InjectRepository(RuleAssignment)
    private readonly repository: Repository<RuleAssignment>,
  ) {}

  async create(data: Partial<RuleAssignment>): Promise<RuleAssignment> {
    const assignment = this.repository.create(data);
    return this.repository.save(assignment);
  }

  async findByRule(
    ruleId: string,
    organizationId: string,
  ): Promise<RuleAssignment[]> {
    return this.repository.find({
      where: {
        rule_id: ruleId,
        organization_id: organizationId,
        is_deleted: false,
      },
      order: { assignment_type: 'ASC', created_at: 'DESC' },
    });
  }

  async findActiveByTarget(
    organizationId: string,
    assignmentType: AssignmentType,
    targetId: string,
  ): Promise<RuleAssignment | null> {
    return this.repository.findOne({
      where: {
        organization_id: organizationId,
        assignment_type: assignmentType,
        target_id: targetId,
        is_deleted: false,
      },
      relations: ['rule'],
    });
  }

  /**
   * Employee assignment → department assignment → the org's default rule.
   */
  async findEffectiveRuleForEmployee(
    organizationId: string,
    employeeId: string,
    departmentId?: string,
  ): Promise<EffectiveRuleAssignment | null> {
    const emp = await this.findActiveByTarget(
      organizationId,
      AssignmentType.EMPLOYEE,
      employeeId,
    );
    if (emp) return emp;
    if (departmentId) {
      const dept = await this.findActiveByTarget(
        organizationId,
        AssignmentType.DEPARTMENT,
        departmentId,
      );
      if (dept) return dept;
    }
    const fallback = await this.findOrgDefaultRule(organizationId);
    return fallback
      ? { rule_id: fallback.id, rule: fallback, is_org_default: true }
      : null;
  }

  async findOrgDefaultRule(
    organizationId: string,
  ): Promise<AttendanceRule | null> {
    const manager = this.repository.manager;
    if (!manager || typeof manager.findOne !== 'function') return null;
    return manager.findOne(AttendanceRule, {
      where: {
        organization_id: organizationId,
        is_default: true,
        is_deleted: false,
        status: Status.ACTIVE,
      },
    });
  }

  /**
   * Removes the given targets from a rule. Only rows that point at this rule
   * are touched, so it never clears an assignment to a different rule.
   * Returns how many assignments were removed.
   */
  async bulkUnassign(
    ruleId: string,
    organizationId: string,
    assignmentType: AssignmentType,
    targetIds: string[],
    deletedBy: string,
  ): Promise<number> {
    if (targetIds.length === 0) return 0;
    const result = await this.repository
      .createQueryBuilder()
      .update(RuleAssignment)
      .set({ is_deleted: true, deleted_at: new Date(), deleted_by: deletedBy })
      .where('organization_id = :orgId', { orgId: organizationId })
      .andWhere('rule_id = :ruleId', { ruleId })
      .andWhere('assignment_type = :type', { type: assignmentType })
      .andWhere('target_id IN (:...ids)', { ids: targetIds })
      .andWhere('is_deleted = false')
      .execute();
    return result.affected ?? 0;
  }

  /**
   * Atomically replaces all assignments for the given targets in one transaction.
   * Drops N*2 round-trips (loop of softDelete + create) to 2 queries total.
   */
  async bulkAssign(
    ruleId: string,
    assignmentType: AssignmentType,
    targetIds: string[],
    ctx: BulkAssignContext,
  ): Promise<void> {
    if (targetIds.length === 0) return;

    await this.repository.manager.transaction(async (manager) => {
      await manager
        .createQueryBuilder()
        .update(RuleAssignment)
        .set({
          is_deleted: true,
          deleted_at: new Date(),
          deleted_by: ctx.userId,
        })
        .where('organization_id = :orgId', { orgId: ctx.organizationId })
        .andWhere('assignment_type = :type', { type: assignmentType })
        .andWhere('target_id IN (:...ids)', { ids: targetIds })
        .andWhere('is_deleted = false')
        .execute();

      await manager
        .createQueryBuilder()
        .insert()
        .into(RuleAssignment)
        .values(
          targetIds.map((targetId) => ({
            rule_id: ruleId,
            assignment_type: assignmentType,
            target_id: targetId,
            organization_id: ctx.organizationId,
            enterprise_id: ctx.enterpriseId,
            modified_by: ctx.userId,
          })),
        )
        .execute();
    });
  }

  async softDeleteByTarget(
    organizationId: string,
    assignmentType: AssignmentType,
    targetId: string,
    deletedBy?: string,
  ): Promise<void> {
    await this.repository.update(
      {
        organization_id: organizationId,
        assignment_type: assignmentType,
        target_id: targetId,
        is_deleted: false,
      },
      { is_deleted: true, deleted_at: new Date(), deleted_by: deletedBy },
    );
  }
}
