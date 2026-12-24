import { Injectable } from '@nestjs/common';
import { onCacheInvalidation } from '../../common/cache/cache-bus';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';

import { Department } from '../departments/entities/department.entity';
import { Designation } from '../designations/entities/designation.entity';
import { CompanyPolicy } from '../company-policy/entities/company-policy.entity';
import { PayrollComponent } from '../payroll/entities/payroll-component.entity';
import { SalaryTemplate } from '../payroll/entities/salary-template.entity';
import { User } from '../user/entities/user.entity';
import { LeaveConfig } from '../leave-config/entities/leave-config.entity';
import { AttendanceRule } from '../attendance/entities/attendance-rule.entity';

export interface SetupStatusResponse {
  totalSteps: number;
  completedSteps: number;
  completionPercentage: number;
  steps: {
    DEPARTMENTS: boolean;
    DESIGNATIONS: boolean;
    COMPANY_POLICIES: boolean;
    PAYROLL: boolean;
    LEAVE: boolean;
    ATTENDANCE: boolean;
    EMPLOYEES: boolean;
  };
}

/** Cache-bus name cleared when any table counted by setup status changes. */
export const ORG_SETUP_STATUS_CACHE_NAME = 'org-setup-status';
const SETUP_STATUS_CACHE_TTL_MS = 30_000;
const SETUP_STATUS_CACHE_MAX_ENTRIES = 2_000;

@Injectable()
export class OrgSetupService {
  constructor(
    @InjectRepository(Department)
    private departmentRepo: Repository<Department>,
    @InjectRepository(Designation)
    private designationRepo: Repository<Designation>,
    @InjectRepository(CompanyPolicy)
    private companyPolicyRepo: Repository<CompanyPolicy>,
    @InjectRepository(PayrollComponent)
    private payrollComponentRepo: Repository<PayrollComponent>,
    @InjectRepository(SalaryTemplate)
    private salaryTemplateRepo: Repository<SalaryTemplate>,
    @InjectRepository(LeaveConfig)
    private leaveConfigRepo: Repository<LeaveConfig>,
    @InjectRepository(AttendanceRule)
    private attendanceRuleRepo: Repository<AttendanceRule>,
    @InjectRepository(User)
    private userRepo: Repository<User>,
  ) {
    onCacheInvalidation(ORG_SETUP_STATUS_CACHE_NAME, () =>
      this.statusCache.clear(),
    );
  }

  /**
   * The web app asks for setup status on every screen; it runs ten counts.
   * Cached per organisation for a short time and cleared whenever one of the
   * counted tables is written (OrgSetupStatusCacheSubscriber + cache bus).
   */
  private readonly statusCache = new Map<
    string,
    { expiresAt: number; value: Promise<SetupStatusResponse> }
  >();

  async getSetupStatus(orgId: string): Promise<SetupStatusResponse> {
    const now = Date.now();
    const hit = this.statusCache.get(orgId);
    if (hit && hit.expiresAt > now) return hit.value;
    const value = this.computeSetupStatus(orgId);
    if (this.statusCache.size >= SETUP_STATUS_CACHE_MAX_ENTRIES) {
      const oldest = this.statusCache.keys().next().value;
      if (oldest !== undefined) this.statusCache.delete(oldest);
    }
    this.statusCache.set(orgId, {
      expiresAt: now + SETUP_STATUS_CACHE_TTL_MS,
      value,
    });
    value.catch(() => {
      if (this.statusCache.get(orgId)?.value === value) {
        this.statusCache.delete(orgId);
      }
    });
    return value;
  }

  private async computeSetupStatus(
    orgId: string,
  ): Promise<SetupStatusResponse> {
    // Platform default departments/designations are copied into every new org on
    // creation (keeping the template's code). Those seeded copies must NOT count as
    // the org having set up depts/designations itself — only user-created records do.
    // The unique (org, code) constraint means a user-created record can't reuse a
    // seeded code, so excluding the default codes cleanly isolates user-created ones.
    const [defaultDepartments, defaultDesignations] = await Promise.all([
      this.departmentRepo.find({
        where: { is_default: true, is_deleted: false },
        select: ['code'],
      }),
      this.designationRepo.find({
        where: { is_default: true, is_deleted: false },
        select: ['code'],
      }),
    ]);
    const seededDeptCodes = defaultDepartments
      .map((d) => d.code)
      .filter(Boolean);
    const seededDesigCodes = defaultDesignations
      .map((d) => d.code)
      .filter(Boolean);

    const [
      departmentsCount,
      designationsCount,
      companyPoliciesCount,
      payrollComponentCount,
      salaryTemplateCount,
      leaveConfigCount,
      attendanceRuleCount,
      employeesCount,
    ] = await Promise.all([
      this.departmentRepo.count({
        where: {
          organization_id: orgId,
          is_deleted: false,
          ...(seededDeptCodes.length ? { code: Not(In(seededDeptCodes)) } : {}),
        },
      }),
      this.designationRepo.count({
        where: {
          org_id: orgId,
          is_deleted: false,
          ...(seededDesigCodes.length
            ? { code: Not(In(seededDesigCodes)) }
            : {}),
        },
      }),
      this.companyPolicyRepo.count({
        where: { organization_id: orgId, is_deleted: false },
      }),
      this.payrollComponentRepo.count({
        where: { organization_id: orgId, is_active: true },
      }),
      this.salaryTemplateRepo.count({
        where: { organization_id: orgId, is_active: true },
      }),
      this.leaveConfigRepo.count({ where: { organization_id: orgId } }),
      this.attendanceRuleRepo.count({ where: { organization_id: orgId } }),
      this.userRepo.count({ where: { organization_id: orgId } }),
    ]);

    const steps = {
      DEPARTMENTS: departmentsCount > 0,
      DESIGNATIONS: designationsCount > 0,
      COMPANY_POLICIES: companyPoliciesCount > 0,
      PAYROLL: payrollComponentCount > 0 && salaryTemplateCount > 0,
      LEAVE: leaveConfigCount > 0,
      ATTENDANCE: attendanceRuleCount > 0,
      EMPLOYEES: employeesCount > 1, // > 1 because the admin themselves is 1
    };

    const totalSteps = 7;
    const completedSteps = Object.values(steps).filter(Boolean).length;
    const completionPercentage = (completedSteps / totalSteps) * 100;

    return {
      totalSteps,
      completedSteps,
      completionPercentage,
      steps,
    };
  }
}
