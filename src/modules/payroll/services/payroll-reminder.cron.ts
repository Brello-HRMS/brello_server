import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PayrollSetting } from '../entities/payroll-setting.entity';
import { PayrollSourceRepository } from '../repositories/payroll-source.repository';
import { LeaveRequest } from '../../leave-request/entities/leave-request.entity';
import { LeaveRequestStatus } from '../../leave-request/enums';
import { NotificationService } from '../../notification/services/notification.service';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';
import { RunOnce } from '../../../common/cron/run-once.decorator';

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * A few days before each org's payout date, warns payroll admins when inputs
 * aren't ready — unfinalized (pending-approval) attendance, pending
 * auto-checkout corrections, or undecided leave requests in the current month.
 */
@Injectable()
export class PayrollReminderCron {
  private readonly logger = new Logger(PayrollReminderCron.name);

  constructor(
    @InjectRepository(PayrollSetting)
    private readonly payrollSettingRepository: Repository<PayrollSetting>,
    @InjectRepository(LeaveRequest)
    private readonly leaveRepo: Repository<LeaveRequest>,
    private readonly sourceRepo: PayrollSourceRepository,
    @Optional()
    private readonly notificationService?: NotificationService,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  @RunOnce('PayrollReminderCron.handleCron')
  async handleCron() {
    const settings = await this.payrollSettingRepository.find();

    const today = new Date();
    const dayOfMonth = today.getUTCDate();
    const year = today.getUTCFullYear();
    const monthIdx = today.getUTCMonth();
    const fromDate = `${year}-${pad(monthIdx + 1)}-01`;
    const lastDay = new Date(Date.UTC(year, monthIdx + 1, 0)).getUTCDate();
    const toDate = `${year}-${pad(monthIdx + 1)}-${pad(lastDay)}`;

    for (const setting of settings) {
      if (!setting.organization_id) continue;

      // Fire ~4 days before the payout date (fallback to the 28th).
      let triggerDate = (setting.payout_date ?? 28) - 4;
      if (triggerDate <= 0) triggerDate = 28;
      if (dayOfMonth !== triggerDate) continue;

      try {
        const pendingAttendance =
          await this.sourceRepo.findEmployeesWithPendingAttendance(
            setting.organization_id,
            fromDate,
            toDate,
          );
        const pendingCorrections =
          await this.sourceRepo.findEmployeesWithPendingCorrections(
            setting.organization_id,
            fromDate,
            toDate,
          );
        const pendingLeaves = await this.leaveRepo.count({
          where: {
            organization_id: setting.organization_id,
            request_status: LeaveRequestStatus.PENDING,
          },
        });

        if (
          pendingAttendance.length > 0 ||
          pendingCorrections.length > 0 ||
          pendingLeaves > 0
        ) {
          this.logger.warn(
            `Payroll prep reminder for org ${setting.organization_id}: ` +
              `${pendingAttendance.length} attendance pending-approval, ` +
              `${pendingCorrections.length} auto-checkout correction(s) pending, ` +
              `${pendingLeaves} leave request(s) pending. Resolve before processing payroll.`,
          );

          if (this.notificationService) {
            await this.notificationService.notifyOrgAdmins({
              organizationId: setting.organization_id,
              event_type: NotificationEventType.PAYROLL_REMINDER,
              title:
                'Action Required: Pending items before upcoming payroll run',
              message:
                `Your payroll payout date (${setting.payout_date ?? 28}th) is approaching, ` +
                `and there are unresolved items that could affect salary calculations.`,
              metadata: {
                category: 'Payroll Readiness',
                details: [
                  {
                    label: 'Pending Remote Attendance',
                    value: String(pendingAttendance.length),
                  },
                  {
                    label: 'Pending Auto-Checkout Corrections',
                    value: String(pendingCorrections.length),
                  },
                  {
                    label: 'Pending Leave Requests',
                    value: String(pendingLeaves),
                  },
                ],
                highlightText:
                  'Please approve or reject all pending items before processing and locking payroll.',
                highlightTone: 'warning',
                ctaLabel: 'Open Payroll',
                ctaUrl: `${this.notificationService.getFrontendUrl()}/payroll`,
              },
            });
          }
        }
      } catch (err) {
        this.logger.error(
          `Payroll reminder check failed for org ${setting.organization_id}: ${
            (err as Error).message
          }`,
        );
      }
    }
  }
}
