import {
  Injectable,
  BadRequestException,
  ConflictException,
  Inject,
  Logger,
  Optional,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { PayrollRunRepository } from '../repositories/payroll-run.repository';
import { PayrollRunItemRepository } from '../repositories/payroll-run-item.repository';
import { PayrollAdjustmentRepository } from '../repositories/payroll-adjustment.repository';
import { PayrollReimbursementRepository } from '../repositories/payroll-reimbursement.repository';
import { EmployeeSalaryRepository } from '../repositories/employee-salary.repository';
import { PayrollSourceRepository } from '../repositories/payroll-source.repository';
import { PayrollCalculationEngine } from './payroll-calculation.service';
import { PayrollRunService } from './payroll-run.service';
import { PayslipPdfService } from './payslip-pdf.service';
import { AuditContextService } from '../../audit/services/audit-context.service';
import { NotificationService } from '../../notification/services/notification.service';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';
import { PayrollRun } from '../entities/payroll-run.entity';
import { PayrollRunItem } from '../entities/payroll-run-item.entity';
import { PayrollSetting } from '../entities/payroll-setting.entity';
import {
  buildAttendancePayrollSnapshot,
  resolveAttendanceWindowEnd,
  toPayrollDateStr,
} from '../utils/payroll-attendance.util';
import { QUEUE_TOKENS } from '../../queue/queue.constants';
import {
  ComponentType,
  PayrollItemStatus,
  PayrollRunStatus,
  PayoutStatus,
} from '../enums/payroll.enum';

/**
 * Runs with more employees than this are processed by the payroll worker, so
 * the request returns straight away. Smaller runs are still processed inline.
 */
export const PAYROLL_INLINE_PROCESS_LIMIT = 100;

export type PayrollJob =
  | {
      kind: 'process';
      user: LoggedInUser;
      runId: string;
      previousStatus: PayrollRunStatus;
    }
  | { kind: 'after-lock'; user: LoggedInUser; runId: string };

const PAYROLL_JOB_OPTIONS = {
  attempts: 1,
  removeOnComplete: { count: 50 },
  removeOnFail: { count: 100 },
} as const;

const round2 = (n: number): number =>
  Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Runs the calculation engine across a prepared run. For each employee it
 * resolves the active salary structure, applies LOP from the attendance
 * snapshot, folds in manual adjustments and approved reimbursements, then freezes
 * the result on the item. Run totals are rolled up and the run is marked
 * Completed. Idempotent — a run can be re-processed until it is Locked.
 */
@Injectable()
export class PayrollProcessingService {
  private readonly logger = new Logger(PayrollProcessingService.name);

  constructor(
    private readonly runRepo: PayrollRunRepository,
    private readonly itemRepo: PayrollRunItemRepository,
    private readonly adjustmentRepo: PayrollAdjustmentRepository,
    private readonly reimbursementRepo: PayrollReimbursementRepository,
    private readonly salaryRepo: EmployeeSalaryRepository,
    private readonly calcEngine: PayrollCalculationEngine,
    private readonly runService: PayrollRunService,
    private readonly payslipPdf: PayslipPdfService,
    private readonly auditContext: AuditContextService,
    private readonly notificationService: NotificationService,
    @Optional()
    private readonly sourceRepo?: PayrollSourceRepository,
    @Optional()
    @InjectRepository(PayrollSetting)
    private readonly settingRepo?: Repository<PayrollSetting>,
    @Optional()
    @Inject(QUEUE_TOKENS.PAYROLL)
    private readonly payrollQueue?: Queue,
  ) {}

  async process(user: LoggedInUser, runId: string) {
    const run = await this.runService.getRun(user, runId);
    this.assertMutable(run);

    // Guard against a concurrent/double-submitted process of the same run.
    if (run.run_status === PayrollRunStatus.PROCESSING) {
      throw new ConflictException(
        'Payroll run is already being processed. Please wait for it to finish.',
      );
    }

    const items = await this.itemRepo.findAllByRun(runId);
    if (!items.length) {
      throw new BadRequestException(
        'No employees to process. Prepare the payroll run first.',
      );
    }

    await this.assertNoPendingCorrections(user, run);

    const previousStatus = run.run_status;
    run.run_status = PayrollRunStatus.PROCESSING;
    await this.runRepo.save(run);

    if (this.payrollQueue && items.length > PAYROLL_INLINE_PROCESS_LIMIT) {
      const job: PayrollJob = { kind: 'process', user, runId, previousStatus };
      try {
        await this.payrollQueue.add('process', job, PAYROLL_JOB_OPTIONS);
        this.logger.log(
          `Queued run ${runId} for background processing (${items.length} employees)`,
        );
        return {
          run_id: runId,
          queued: true,
          total: items.length,
          processed: 0,
          errors: 0,
          totals: this.totals(run),
        };
      } catch (err) {
        this.logger.warn(
          `Could not queue run ${runId}, processing inline: ${String(err)}`,
        );
      }
    }

    return this.computeRun(user, run, items, previousStatus);
  }

  /**
   * Same rule as the validation endpoint's can_process: auto-checkout
   * corrections still awaiting HR review in the pay period block processing,
   * because the corrected hours could change pay.
   */
  async assertNoPendingCorrections(
    user: LoggedInUser,
    run: PayrollRun,
  ): Promise<void> {
    if (!this.sourceRepo) return;
    const setting = this.settingRepo
      ? await this.settingRepo.findOne({
          where: {
            enterprise_id: user.enterpriseId,
            organization_id: user.organizationId,
          },
        })
      : null;
    const pending = await this.sourceRepo.findEmployeesWithPendingCorrections(
      user.organizationId,
      toPayrollDateStr(run.pay_period_from),
      resolveAttendanceWindowEnd(run, setting),
    );
    if (pending.length > 0) {
      throw new BadRequestException({
        message: `${pending.length} employee${pending.length === 1 ? ' has' : 's have'} attendance corrections waiting for review in this pay period. Approve or reject them before calculating payroll.`,
        errorCode: 'PENDING_ATTENDANCE_CORRECTIONS',
      });
    }
  }

  /** Called by the payroll worker for a run queued by process(). */
  async runQueuedProcess(job: Extract<PayrollJob, { kind: 'process' }>) {
    const run = await this.runService.getRun(job.user, job.runId);
    if (run.run_status !== PayrollRunStatus.PROCESSING) {
      this.logger.warn(
        `Skipping queued processing of run ${job.runId}: status is ${run.run_status}`,
      );
      return null;
    }
    const items = await this.itemRepo.findAllByRun(job.runId);
    return this.computeRun(job.user, run, items, job.previousStatus);
  }

  /**
   * Computes every item and marks the run Completed. If anything throws, the run
   * goes back to the status it had before processing so it is not left stuck.
   */
  private async computeRun(
    user: LoggedInUser,
    run: PayrollRun,
    items: PayrollRunItem[],
    previousStatus: PayrollRunStatus,
  ) {
    let processed = 0;
    let errors = 0;
    try {
      for (const item of items) {
        await this.computeItem(user, run, item);
        if (item.item_status === PayrollItemStatus.PROCESSED) processed++;
        else errors++;
      }

      this.applyRollup(run, items);
      run.run_status = PayrollRunStatus.COMPLETED;
      run.processed_at = nowOrNull();
      run.processed_by = user.userId;
      await this.runRepo.save(run);
    } catch (err) {
      run.run_status = previousStatus;
      try {
        await this.runRepo.save(run);
      } catch (saveErr) {
        this.logger.error(
          `Could not reset status of run ${run.id}: ${String(saveErr)}`,
        );
      }
      throw err;
    }

    this.logger.log(
      `Processed run ${run.id}: ${processed} processed, ${errors} errors, net ${run.total_net}`,
    );
    return {
      run_id: run.id,
      queued: false,
      total: items.length,
      processed,
      errors,
      totals: this.totals(run),
    };
  }

  /** Recalculates a single employee (e.g. after an adjustment or attendance fix). */
  async reprocessItem(user: LoggedInUser, runId: string, itemId: string) {
    const run = await this.runService.getRun(user, runId);
    this.assertMutable(run);
    if (run.run_status === PayrollRunStatus.PROCESSING) {
      throw new ConflictException(
        'Payroll run is currently being processed. Wait before reprocessing an item.',
      );
    }

    const item = await this.itemRepo.findById(
      user.organizationId,
      runId,
      itemId,
    );
    if (!item) {
      throw new BadRequestException('Payroll item not found.');
    }

    this.auditContext.setPreValue(item as unknown as Record<string, unknown>);

    await this.computeItem(user, run, item);

    const items = await this.itemRepo.findAllByRun(runId);
    this.applyRollup(run, items);
    await this.runRepo.save(run);

    return item;
  }

  /**
   * Finalizes a run. Permitted only when every employee is PROCESSED. Marks the
   * consumed reimbursements as paid and freezes the run — no further edits.
   */
  async lock(user: LoggedInUser, runId: string) {
    const run = await this.runService.getRun(user, runId);

    if (run.run_status === PayrollRunStatus.LOCKED) {
      throw new ConflictException('Payroll run is already locked.');
    }
    if (run.run_status !== PayrollRunStatus.COMPLETED) {
      throw new BadRequestException(
        'Payroll must be processed before it can be locked.',
      );
    }

    const counts = await this.itemRepo.countByStatus(runId);
    if (
      counts[PayrollItemStatus.PENDING] > 0 ||
      counts[PayrollItemStatus.ERROR] > 0
    ) {
      throw new BadRequestException(
        'All employees must be processed successfully before locking. ' +
          `${counts[PayrollItemStatus.ERROR]} error(s), ` +
          `${counts[PayrollItemStatus.PENDING]} pending.`,
      );
    }

    const lockedAt = nowOrNull();
    await this.reimbursementRepo.markPaidForRun(runId, lockedAt);

    run.run_status = PayrollRunStatus.LOCKED;
    run.locked_at = lockedAt;
    run.locked_by = user.userId;
    await this.runRepo.save(run);

    this.logger.log(`Payroll run ${runId} locked by ${user.userId}`);

    // Payslip PDFs and employee notifications can take minutes for a large run,
    // so they run in the payroll worker when the queue is available.
    const job: PayrollJob = { kind: 'after-lock', user, runId };
    let queued = false;
    if (this.payrollQueue) {
      try {
        await this.payrollQueue.add('after-lock', job, PAYROLL_JOB_OPTIONS);
        queued = true;
      } catch (err) {
        this.logger.warn(
          `Could not queue payslips for run ${runId}, sending inline: ${String(err)}`,
        );
      }
    }
    if (!queued) await this.sendPayslips(user, run);

    return run;
  }

  /** Called by the payroll worker after a run is locked. */
  async runQueuedAfterLock(job: Extract<PayrollJob, { kind: 'after-lock' }>) {
    const run = await this.runService.getRun(job.user, job.runId);
    if (run.run_status !== PayrollRunStatus.LOCKED) return;
    await this.sendPayslips(job.user, run);
  }

  /** Renders and stores payslip PDFs, then tells each employee. */
  private async sendPayslips(user: LoggedInUser, run: PayrollRun) {
    // Render & store payslip PDFs. Per-item failures are swallowed inside the
    // service so a storage hiccup never leaves the run half-locked.
    await this.payslipPdf.generateForRun(user, run);

    // Notify employees with payslip PDF attachment & portal link
    const allItems = await this.itemRepo.findAllByRun(run.id);
    const periodLabel = `${String(run.month).toUpperCase()} ${run.year}`;
    const payslipsUrl = `${this.notificationService.getFrontendUrl?.() ?? 'http://localhost:5173'}/payslips/me`;

    for (const item of allItems) {
      if (item.item_status === PayrollItemStatus.PROCESSED) {
        let attachments: { filename: string; url: string }[] | undefined;
        try {
          const pdf = await this.payslipPdf.getDownloadUrl(
            user,
            run.id,
            item.id,
          );
          if (pdf?.url) {
            attachments = [
              {
                filename: `Payslip_${String(run.month).toUpperCase()}_${run.year}.pdf`,
                url: pdf.url,
              },
            ];
          }
        } catch {
          // Non-fatal: still send payslip availability email with portal link
        }

        const netPayLabel = `₹${Number(item.net ?? 0).toLocaleString('en-IN', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`;

        this.notificationService
          .broadcastAllChannels({
            user_id: item.user_id,
            organization_id: run.organization_id,
            title: `Payslip Available — ${periodLabel}`,
            message: `Your payslip for ${periodLabel} is now finalized and available to view and download.`,
            event_type: NotificationEventType.PAYROLL_LOCKED,
            attachments,
            metadata: {
              category: 'Payslip',
              details: [
                { label: 'Pay Period', value: periodLabel },
                { label: 'Net Pay', value: netPayLabel },
              ],
              ctaLabel: 'View Payslip',
              ctaUrl: payslipsUrl,
            },
          })
          .catch((err) =>
            this.logger.error(
              `Failed to notify user ${item.user_id}: ${err.message}`,
            ),
          );
      }
    }
  }

  /**
   * Records payout/disbursement of a locked run. Marks the targeted processed
   * items PAID (all of them, or a subset via item_ids) and stamps the run with a
   * payout reference. The run flips to fully disbursed once every processed item
   * is paid.
   */
  async disburse(
    user: LoggedInUser,
    runId: string,
    dto: { reference?: string; item_ids?: string[] },
  ) {
    const run = await this.runService.getRun(user, runId);
    if (run.run_status !== PayrollRunStatus.LOCKED) {
      throw new BadRequestException(
        'Payroll must be locked before it can be marked as disbursed.',
      );
    }

    const items = await this.itemRepo.findAllByRun(runId);
    const processed = items.filter(
      (i) => i.item_status === PayrollItemStatus.PROCESSED,
    );
    if (processed.length === 0) {
      throw new BadRequestException(
        'No processed items available to disburse.',
      );
    }

    let target = processed;
    if (dto.item_ids?.length) {
      const uniqueWanted = Array.from(new Set(dto.item_ids));
      const processedById = new Map(processed.map((i) => [i.id, i]));
      const missingOrUnprocessed = uniqueWanted.filter(
        (id) => !processedById.has(id),
      );
      if (missingOrUnprocessed.length > 0) {
        throw new BadRequestException(
          'Some provided items are not processed or do not belong to this run.',
        );
      }
      target = uniqueWanted.map((id) => processedById.get(id)!);
    }

    if (target.every((i) => i.payout_status === PayoutStatus.PAID)) {
      throw new ConflictException(
        'Targeted payroll items have already been disbursed.',
      );
    }

    const unpaidTargets = target.filter(
      (i) => i.payout_status !== PayoutStatus.PAID,
    );
    const invalidNetItem = unpaidTargets.find(
      (i) =>
        i.net != null && (!Number.isFinite(Number(i.net)) || Number(i.net) < 0),
    );
    if (invalidNetItem) {
      throw new BadRequestException(
        `Cannot disburse item ${invalidNetItem.id} with negative or invalid net pay.`,
      );
    }

    const paidAt = nowOrNull();
    let markedPaid = 0;
    for (const item of unpaidTargets) {
      item.payout_status = PayoutStatus.PAID;
      item.paid_at = paidAt;
      item.modified_by = user.userId;
      markedPaid++;
    }
    await this.itemRepo.saveMany(unpaidTargets);

    run.is_disbursed = processed.every(
      (i) => i.payout_status === PayoutStatus.PAID,
    );
    run.disbursed_at = paidAt;
    run.disbursed_by = user.userId;
    const trimmedRef = dto.reference?.trim();
    if (trimmedRef) run.disbursement_reference = trimmedRef;
    await this.runRepo.save(run);

    this.logger.log(
      `Payroll run ${runId} disbursement recorded by ${user.userId} (${markedPaid} paid)`,
    );
    return {
      run_id: runId,
      marked_paid: markedPaid,
      total_processed: processed.length,
      is_disbursed: run.is_disbursed,
    };
  }

  // ─── Internals ────────────────────────────────────────────────────────────────

  private assertMutable(run: PayrollRun): void {
    if (run.run_status === PayrollRunStatus.LOCKED) {
      throw new ConflictException(
        'Payroll run is locked and cannot be changed.',
      );
    }
  }

  /**
   * Resolves salary + adjustments + reimbursements for one item and writes the
   * frozen result back onto it. Marks ERROR (and releases any reimbursements)
   * when no active salary structure exists.
   */
  private async computeItem(
    user: LoggedInUser,
    run: PayrollRun,
    item: PayrollRunItem,
  ): Promise<void> {
    const salary = await this.salaryRepo.findActiveSalary(item.user_id);
    if (!salary) {
      await this.reimbursementRepo.releaseForUser(
        user.organizationId,
        item.user_id,
        run.id,
      );
      this.markError(item, user.userId, 'No active salary structure assigned.');
      await this.itemRepo.save(item);
      return;
    }

    const withComponents = await this.salaryRepo.findSalaryWithComponents(
      salary.id,
    );
    const components = withComponents?.components ?? [];
    const earnings = components
      .filter((c) => c.component_type === ComponentType.EARNING)
      .map((c) => ({
        name: c.component_name,
        type: c.component_type,
        value: Number(c.value),
      }));
    const deductions = components
      .filter((c) => c.component_type === ComponentType.DEDUCTION)
      .map((c) => ({
        name: c.component_name,
        type: c.component_type,
        value: Number(c.value),
      }));

    const adjustments = await this.adjustmentRepo.sumForUser(
      run.id,
      item.user_id,
    );

    // Per-employee statutory override (PF applicability / override base), as of
    // the pay-period end.
    const statutoryOverride = await this.salaryRepo.findActiveStatutoryOverride(
      item.user_id,
      run.pay_period_to,
    );

    // Refresh attendance + leave + overtime directly before payout so any
    // approved regularizations, remote approvals, half-days, or OT are included.
    let overtimeMinutes = 0;
    let overtimeMultiplier = 1;
    let fullDayHours = 8;
    if (this.sourceRepo && run.pay_period_from && run.pay_period_to) {
      const snapshot = await buildAttendancePayrollSnapshot({
        sourceRepo: this.sourceRepo,
        settingRepo: this.settingRepo,
        organizationId: user.organizationId,
        enterpriseId: user.enterpriseId,
        userId: item.user_id,
        run,
      });
      item.total_working_days = snapshot.working_days;
      item.present_days = snapshot.present_days;
      item.paid_leave_days = snapshot.paid_leave_days;
      item.lop_days = snapshot.lop_days;
      overtimeMinutes = snapshot.overtime_minutes;
      overtimeMultiplier = snapshot.overtime_multiplier;
      fullDayHours = snapshot.full_day_hours;
    }

    const result = await this.calcEngine.calculate(
      user.enterpriseId,
      user.organizationId,
      { earnings, deductions },
      {
        bonus: adjustments.bonus || undefined,
        lwp_days: item.lop_days || undefined,
        total_working_days: item.total_working_days || undefined,
        overtime_minutes: overtimeMinutes || undefined,
        overtime_multiplier: overtimeMinutes ? overtimeMultiplier : undefined,
        full_day_hours: overtimeMinutes ? fullDayHours : undefined,
      },
      statutoryOverride
        ? {
            pf_applicable: statutoryOverride.pf_applicable,
            pf_override_salary: statutoryOverride.pf_override_salary ?? null,
          }
        : undefined,
    );

    // Manual deduction adjustments (applied after the engine, like dry-run),
    // capped at remaining net pay so deductions cannot turn net pay negative.
    if (adjustments.deduction && adjustments.deduction > 0) {
      const appliedDeduction = round2(
        Math.min(adjustments.deduction, Math.max(0, result.net)),
      );
      if (appliedDeduction < adjustments.deduction) {
        result.warnings.push(
          'Manual deduction exceeded payable earnings and was capped to prevent negative net pay.',
        );
      }
      if (appliedDeduction > 0) {
        result.deductions_total = round2(
          result.deductions_total + appliedDeduction,
        );
        result.net = Math.max(0, round2(result.net - appliedDeduction));
        result.deductions.push({
          name: 'Adjustments (Deduction)',
          type: 'dynamic',
          value: appliedDeduction,
          calculated_value: appliedDeduction,
        });
      }
    }

    // Approved reimbursements are added on top of net pay (decision: add to net).
    const reimbursements = await this.reimbursementRepo.findIncludable(
      user.organizationId,
      item.user_id,
      run.id,
    );
    const reimbTotal = round2(
      reimbursements.reduce((sum, r) => sum + Number(r.amount), 0),
    );
    if (reimbTotal > 0) {
      result.net += reimbTotal;
      result.earnings.push({
        name: 'Reimbursements',
        type: 'reimbursement',
        value: reimbTotal,
        calculated_value: reimbTotal,
      });
      await this.reimbursementRepo.stampProcessed(
        reimbursements.map((r) => r.id),
        run.id,
      );
    }

    item.gross = round2(result.gross);
    item.deductions_total = round2(result.deductions_total);
    item.net = Math.max(0, round2(result.net));
    item.employer_contribution = round2(result.employer_contribution);
    item.reimbursement_total = reimbTotal;
    item.bonus_total = round2(adjustments.bonus);
    item.calc_breakdown = {
      earnings: result.earnings,
      deductions: result.deductions,
      warnings: result.warnings,
      attendance: {
        total_working_days: Number(item.total_working_days ?? 0),
        present_days: Number(item.present_days ?? 0),
        paid_leave_days: Number(item.paid_leave_days ?? 0),
        lop_days: Number(item.lop_days ?? 0),
        lop_deduction: round2(
          (result as { lop_deduction?: number }).lop_deduction ?? 0,
        ),
        overtime_minutes: overtimeMinutes,
        overtime_pay: round2(
          (result as { overtime_pay?: number }).overtime_pay ?? 0,
        ),
      },
    };
    item.item_status = PayrollItemStatus.PROCESSED;
    item.error_message = null;
    item.modified_by = user.userId;
    await this.itemRepo.save(item);
  }

  private markError(
    item: PayrollRunItem,
    userId: string,
    message: string,
  ): void {
    item.item_status = PayrollItemStatus.ERROR;
    item.error_message = message;
    item.gross = 0;
    item.deductions_total = 0;
    item.net = 0;
    item.employer_contribution = 0;
    item.reimbursement_total = 0;
    item.bonus_total = 0;
    item.calc_breakdown = null;
    item.modified_by = userId;
  }

  /** Recomputes run-level totals from its processed items. */
  private applyRollup(run: PayrollRun, items: PayrollRunItem[]): void {
    const processed = items.filter(
      (i) => i.item_status === PayrollItemStatus.PROCESSED,
    );
    run.total_employees = items.length;
    run.total_gross = round2(sum(processed, (i) => Number(i.gross)));
    run.total_deductions = round2(
      sum(processed, (i) => Number(i.deductions_total)),
    );
    run.total_net = round2(sum(processed, (i) => Number(i.net)));
    run.total_employer_contribution = round2(
      sum(processed, (i) => Number(i.employer_contribution)),
    );
    run.total_reimbursement = round2(
      sum(processed, (i) => Number(i.reimbursement_total)),
    );
  }

  private totals(run: PayrollRun) {
    return {
      total_employees: run.total_employees,
      total_gross: run.total_gross,
      total_deductions: run.total_deductions,
      total_net: run.total_net,
      total_employer_contribution: run.total_employer_contribution,
      total_reimbursement: run.total_reimbursement,
    };
  }
}

function sum<T>(rows: T[], pick: (row: T) => number): number {
  return rows.reduce((acc, row) => acc + pick(row), 0);
}

/** Current timestamp; isolated so it is easy to stub in tests. */
function nowOrNull(): Date {
  return new Date();
}
