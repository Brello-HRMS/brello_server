import { Injectable, BadRequestException, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { PayrollRunRepository } from '../repositories/payroll-run.repository';
import { PayrollRunItemRepository } from '../repositories/payroll-run-item.repository';
import { PayrollSourceRepository } from '../repositories/payroll-source.repository';
import { EmployeeSalaryRepository } from '../repositories/employee-salary.repository';
import { PayrollRunService } from './payroll-run.service';
import { AuditContextService } from '../../audit/services/audit-context.service';
import { PayrollSetting } from '../entities/payroll-setting.entity';
import { PayrollRunItem } from '../entities/payroll-run-item.entity';
import { PayrollItemStatus, PayrollRunStatus } from '../enums/payroll.enum';
import {
  buildAttendancePayrollSnapshot,
  resolveAttendanceWindowEnd,
  toPayrollDateStr,
} from '../utils/payroll-attendance.util';

export interface PrepareSummary {
  run_id: string;
  total_employees: number;
  pending: number;
  errors: number;
  warnings: { user_id: string; message: string }[];
}

/**
 * Builds the per-employee item set for a Draft run by pulling the roster and
 * snapshotting attendance + leave for the pay period. Surfaces blocking errors
 * (missing salary structure) as ERROR items so they can be fixed before
 * processing. Idempotent — re-running refreshes every item in place.
 */
@Injectable()
export class PayrollPreparationService {
  private readonly logger = new Logger(PayrollPreparationService.name);

  constructor(
    private readonly runRepo: PayrollRunRepository,
    private readonly itemRepo: PayrollRunItemRepository,
    private readonly sourceRepo: PayrollSourceRepository,
    private readonly salaryRepo: EmployeeSalaryRepository,
    private readonly runService: PayrollRunService,
    private readonly auditContext: AuditContextService,
    @InjectRepository(PayrollSetting)
    private readonly settingRepo: Repository<PayrollSetting>,
  ) {}

  async prepare(user: LoggedInUser, runId: string): Promise<PrepareSummary> {
    const run = await this.runService.getRun(user, runId);
    this.auditContext.setPreValue(run as unknown as Record<string, unknown>);

    if (run.run_status !== PayrollRunStatus.DRAFT) {
      throw new BadRequestException(
        `Payroll can only be prepared while in Draft. This run is ${run.run_status}.`,
      );
    }

    const employees = await this.sourceRepo.findEligibleEmployees(
      user.enterpriseId,
      user.organizationId,
    );

    const warnings: { user_id: string; message: string }[] = [];
    let pending = 0;
    let errors = 0;

    const existingItems = await this.itemRepo.findByRunKeyedByUser(runId);
    const toSave: PayrollRunItem[] = [];

    // The employee query can return a user more than once (several profile
    // rows); each user gets exactly one item per run.
    const seenUsers = new Set<string>();
    const uniqueEmployees = employees.filter((e) => {
      if (seenUsers.has(e.user_id)) return false;
      seenUsers.add(e.user_id);
      return true;
    });

    for (const emp of uniqueEmployees) {
      const item =
        existingItems.get(emp.user_id) ??
        this.itemRepo.create({
          enterprise_id: user.enterpriseId,
          organization_id: user.organizationId,
          payroll_run_id: runId,
          user_id: emp.user_id,
        });

      // Reset any prior calc result — a fresh prepare re-snapshots inputs only.
      item.gross = 0;
      item.deductions_total = 0;
      item.net = 0;
      item.employer_contribution = 0;
      item.reimbursement_total = 0;
      item.bonus_total = 0;
      item.calc_breakdown = null;
      item.modified_by = user.userId;

      const snapshot = await buildAttendancePayrollSnapshot({
        sourceRepo: this.sourceRepo,
        settingRepo: this.settingRepo,
        organizationId: user.organizationId,
        enterpriseId: user.enterpriseId,
        userId: emp.user_id,
        run,
      });

      item.total_working_days = snapshot.working_days;
      item.present_days = snapshot.present_days;
      item.paid_leave_days = snapshot.paid_leave_days;
      item.lop_days = snapshot.lop_days;

      const salary = await this.salaryRepo.findActiveSalary(emp.user_id);
      if (!salary) {
        item.item_status = PayrollItemStatus.ERROR;
        item.error_message = 'No active salary structure assigned.';
        item.salary_snapshot = null;
        errors++;
      } else {
        item.item_status = PayrollItemStatus.PENDING;
        item.error_message = null;
        item.salary_snapshot = {
          salary_id: salary.id,
          version_number: salary.version_number,
          ctc: salary.ctc,
        };
        pending++;
        if (snapshot.no_data) {
          warnings.push({
            user_id: emp.user_id,
            message: 'No attendance records found for this period.',
          });
        }
      }

      toSave.push(item);
    }
    await this.itemRepo.saveMany(toSave);

    run.total_employees = uniqueEmployees.length;
    await this.runRepo.save(run);

    this.logger.log(
      `Prepared run ${runId}: ${uniqueEmployees.length} employees (${pending} pending, ${errors} errors)`,
    );

    return {
      run_id: runId,
      total_employees: uniqueEmployees.length,
      pending,
      errors,
      warnings,
    };
  }

  /**
   * Pre-process validation: lists items that would block a clean run (ERROR
   * status). Returned alongside counts so the UI can gate the Process action.
   */
  async validate(user: LoggedInUser, runId: string) {
    const run = await this.runService.getRun(user, runId);
    const counts = await this.itemRepo.countByStatus(runId);
    const items = await this.itemRepo.findAllByRun(runId);

    const setting = await this.settingRepo.findOne({
      where: {
        enterprise_id: user.enterpriseId,
        organization_id: user.organizationId,
      },
    });
    const fromDate = toPayrollDateStr(run.pay_period_from);
    const toDate = resolveAttendanceWindowEnd(run, setting);

    const blocking = items
      .filter((i) => i.item_status === PayrollItemStatus.ERROR)
      .map((i) => ({
        item_id: i.id,
        user_id: i.user_id,
        error_message: i.error_message,
      }));

    // Business rule: attendance should be finalized before processing. We surface
    // employees with pending-approval attendance as a warning (advisory — it does
    // not hard-block, so orgs that don't use the approval flow aren't stuck).
    const pendingAttendanceEmployees =
      await this.sourceRepo.findEmployeesWithPendingAttendance(
        user.organizationId,
        fromDate,
        toDate,
      );

    // Auto-checkout correction requests still pending HR review block the run —
    // the corrected hours could change pay (auto-checkout.md §12.4).
    const pendingCorrectionEmployees =
      await this.sourceRepo.findEmployeesWithPendingCorrections(
        user.organizationId,
        fromDate,
        toDate,
      );

    return {
      run_id: runId,
      can_process:
        counts[PayrollItemStatus.PENDING] > 0 &&
        blocking.length === 0 &&
        pendingCorrectionEmployees.length === 0,
      counts,
      blocking,
      attendance: {
        finalized: pendingAttendanceEmployees.length === 0,
        pending_approval_count: pendingAttendanceEmployees.length,
        pending_approval_employee_ids: pendingAttendanceEmployees,
      },
      corrections: {
        pending_count: pendingCorrectionEmployees.length,
        pending_employee_ids: pendingCorrectionEmployees,
      },
    };
  }
}
