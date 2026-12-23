import {
  ConflictException,
  Injectable,
  Logger,
  Inject,
  Optional,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Repository } from 'typeorm';
import { NotificationService } from '../../notification/services/notification.service';
import { NotificationType } from '../../../common/enums/notification-type.enum';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';
import { SYSTEM_USER_ID } from '../../../common/constants/system.constants';
import { AttendanceSession } from '../entities/attendance-session.entity';
import { AttendanceRecordRepository } from '../repositories/attendance-record.repository';
import { ShiftRepository } from '../repositories/shift.repository';
import { AttendanceRuleRepository } from '../repositories/attendance-rule.repository';
import { AttendanceService } from './attendance.service';
import { AUDIT_SERVICE_TOKEN } from '../../audit/interfaces/audit-service.interface';
import type { IAuditService } from '../../audit/interfaces/audit-service.interface';
import { AuditAction } from '../../audit/enums/audit-action.enum';
import { AuditLogModule } from '../../audit/enums/audit-log-module.enum';
import {
  assertPayrollUnlocked,
  resolveAutoCheckoutAt,
  formatTime12,
} from './attendance-calc.util';
import { RunOnce } from '../../../common/cron/run-once.decorator';

export interface AutoCheckoutSummary {
  processed: number;
  skipped: number;
  errors: number;
}

const BATCH_LIMIT = 500;

/**
 * Closes attendance sessions employees forgot to check out of. Every 15 minutes
 * it scans open sessions, computes each one's auto-checkout cutoff
 * (min(shift end + grace + sync buffer, check-in + max session hours)), and if
 * the cutoff has passed closes the session AT THE CUTOFF (not now) via the shared
 * AttendanceService.applyCheckout — preserving valid overtime. See auto-checkout.md.
 */
@Injectable()
export class AutoCheckoutService {
  private readonly logger = new Logger(AutoCheckoutService.name);

  constructor(
    @InjectRepository(AttendanceSession)
    private readonly sessionRepo: Repository<AttendanceSession>,
    private readonly recordRepo: AttendanceRecordRepository,
    private readonly shiftRepo: ShiftRepository,
    private readonly ruleRepo: AttendanceRuleRepository,
    @Inject(AUDIT_SERVICE_TOKEN)
    private readonly auditService: IAuditService,
    private readonly attendanceService: AttendanceService,
    private readonly notificationService: NotificationService,
    @Optional()
    private readonly dataSource?: DataSource,
  ) {}

  @Cron('0,15,30,45 * * * *', { name: 'auto-checkout' })
  @RunOnce('AutoCheckoutService.run')
  async run(): Promise<void> {
    try {
      const summary = await this.processOpenSessions();
      if (summary.processed > 0 || summary.errors > 0) {
        this.logger.log(
          `Auto-checkout: processed=${summary.processed}, skipped=${summary.skipped}, errors=${summary.errors}`,
        );
      }
    } catch (err) {
      this.logger.error(`Auto-checkout run failed: ${(err as Error).message}`);
    }
  }

  async processOpenSessions(limit = BATCH_LIMIT): Promise<AutoCheckoutSummary> {
    const summary: AutoCheckoutSummary = {
      processed: 0,
      skipped: 0,
      errors: 0,
    };
    const now = new Date();

    const openSessions = await this.sessionRepo.find({
      where: { check_out_at: IsNull() },
      order: { check_in_at: 'ASC' },
      take: limit,
    });

    for (const session of openSessions) {
      try {
        const orgId = session.organization_id;
        const record = await this.recordRepo.findById(
          session.attendance_record_id,
          orgId,
        );
        if (!record || !record.shift_id || !record.rule_id) {
          summary.skipped++;
          continue;
        }

        const shift = await this.shiftRepo.findOneByOrg(record.shift_id, orgId);
        if (!shift || !shift.auto_checkout_enabled) {
          summary.skipped++;
          continue;
        }

        const rule = await this.ruleRepo.findOneByOrg(record.rule_id, orgId);
        if (!rule) {
          summary.skipped++;
          continue;
        }

        const autoCheckoutAt = resolveAutoCheckoutAt(
          session.check_in_at,
          shift,
        );
        if (now < autoCheckoutAt) {
          summary.skipped++;
          continue;
        }

        await assertPayrollUnlocked(this.dataSource, orgId, record.date);

        const before = {
          worked_minutes: record.worked_minutes,
          attendance_status: record.attendance_status,
        };

        const computed = await this.attendanceService.applyCheckout({
          session,
          record,
          rule,
          shift,
          checkOutAt: autoCheckoutAt,
          performedBy: SYSTEM_USER_ID,
          isAutoCheckout: true,
        });

        await this.auditService.log({
          actor_id: SYSTEM_USER_ID,
          is_platform_admin: false,
          module: AuditLogModule.ATTENDANCE,
          entity_type: 'attendance_record',
          entity_id: record.id,
          action: AuditAction.UPDATE,
          organization_id: orgId,
          enterprise_id: session.enterprise_id,
          ip_address: '127.0.0.1',
          user_agent: 'BrelloCron',
          old_value: before,
          new_value: {
            check_out_at: autoCheckoutAt.toISOString(),
            worked_minutes: computed.worked_minutes,
            attendance_status: computed.attendance_status,
          },
        });

        await this.notifyEmployee(session, record.date, autoCheckoutAt);
        summary.processed++;
      } catch (err) {
        if (err instanceof ConflictException) {
          summary.skipped++;
          continue;
        }
        summary.errors++;
        this.logger.error(
          `Auto-checkout failed for session ${session.id}: ${(err as Error).message}`,
        );
      }
    }

    return summary;
  }

  /**
   * Warns employees ~30 min before their open session is auto-closed, so they can
   * check out with the real time or note they'll need a correction. Deduped via
   * AttendanceSession.reminder_sent. Driven by AttendanceCronService every 30 min.
   */
  async sendPreCheckoutReminders(limit = BATCH_LIMIT): Promise<number> {
    const now = new Date();
    const openSessions = await this.sessionRepo.find({
      where: { check_out_at: IsNull(), reminder_sent: false },
      order: { check_in_at: 'ASC' },
      take: limit,
    });

    let sent = 0;
    for (const session of openSessions) {
      try {
        const orgId = session.organization_id;
        const record = await this.recordRepo.findById(
          session.attendance_record_id,
          orgId,
        );
        if (!record || !record.shift_id) continue;
        const shift = await this.shiftRepo.findOneByOrg(record.shift_id, orgId);
        if (!shift || !shift.auto_checkout_enabled) continue;

        const autoCheckoutAt = resolveAutoCheckoutAt(
          session.check_in_at,
          shift,
        );
        const warningAt = new Date(autoCheckoutAt.getTime() - 30 * 60_000);
        if (now < warningAt || now >= autoCheckoutAt) continue;

        await this.notificationService
          .send({
            user_id: session.employee_id,
            type: NotificationType.IN_APP,
            title: 'Checkout reminder',
            message:
              `Your attendance will be auto-closed at ${formatTime12(autoCheckoutAt)} ` +
              `if you don't check out. If you've already left, check out now or submit a correction after.`,
            metadata: { attendance_session_id: session.id },
          })
          .catch(() => undefined);

        await this.sessionRepo.update(session.id, { reminder_sent: true });
        sent++;
      } catch (err) {
        this.logger.warn(
          `Pre-checkout reminder failed for session ${session.id}: ${
            (err as Error).message
          }`,
        );
      }
    }
    return sent;
  }

  /** Best-effort notification — never block the auto-checkout on a delivery failure. */
  private async notifyEmployee(
    session: AttendanceSession,
    date: string,
    autoCheckoutAt: Date,
  ): Promise<void> {
    try {
      const checkoutTime = formatTime12(autoCheckoutAt);
      await this.notificationService.broadcastAllChannels({
        user_id: session.employee_id,
        organization_id: session.organization_id,
        event_type: NotificationEventType.ATTENDANCE_AUTO_CHECKOUT,
        title: 'Your attendance was auto-closed',
        message:
          `Your attendance for ${date} was auto-closed at ${checkoutTime} ` +
          `because no check-out was recorded. If this is incorrect, submit a correction request.`,
        metadata: {
          attendance_record_id: session.attendance_record_id,
          attendance_session_id: session.id,
          auto_checkout_at: autoCheckoutAt.toISOString(),
          category: 'Attendance',
          details: [
            { label: 'Date', value: date },
            { label: 'Auto Check-Out', value: checkoutTime },
          ],
          highlightText:
            'If your actual departure time was earlier, submit a correction request before payroll locks.',
          highlightTone: 'warning',
          ctaLabel: 'Submit Correction Request',
          ctaUrl: `${this.notificationService.getFrontendUrl()}/attendance/me`,
        },
      });
    } catch (err) {
      this.logger.warn(
        `Auto-checkout notification failed for employee ${session.employee_id}: ${
          (err as Error).message
        }`,
      );
    }
  }
}
