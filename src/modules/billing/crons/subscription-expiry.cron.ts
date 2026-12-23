import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import {
  OrganizationSubscription,
  SubscriptionStatus,
} from '../../plan/entities/organization-subscription.entity';
import { Plan } from '../../plan/entities/plan.entity';
import { InvoiceStatus } from '../entities/invoice.entity';
import { InvoiceRepository } from '../repositories/invoice.repository';
import { BillingNotificationService } from '../services/billing-notification.service';
import { Status } from 'src/common/enums';
import { RunOnce } from '../../../common/cron/run-once.decorator';

@Injectable()
export class SubscriptionExpiryCron {
  private readonly logger = new Logger(SubscriptionExpiryCron.name);
  private readonly graceDays: number;

  constructor(
    @InjectRepository(OrganizationSubscription)
    private readonly subRepo: Repository<OrganizationSubscription>,
    @InjectRepository(Plan)
    private readonly planRepo: Repository<Plan>,
    private readonly invoiceRepo: InvoiceRepository,
    private readonly billingNotification: BillingNotificationService,
    private readonly config: ConfigService,
  ) {
    this.graceDays = Number(this.config.get('billing.GRACE_PERIOD_DAYS') ?? 7);
  }

  // Daily 03:00 server time. Three passes:
  //  1) TRIAL/ACTIVE past end_date → GRACE (+ email notice)
  //  2) GRACE past grace_period_ends_at → EXPIRED (+ email notice)
  //  3) PENDING invoices past due_date → OVERDUE (+ reminder email)
  @Cron('0 0 3 * * *')
  @RunOnce('SubscriptionExpiryCron.run')
  async run(): Promise<void> {
    const now = new Date();
    const toGrace = await this.subRepo.find({
      where: [
        {
          status: Status.ACTIVE,
          sub_status: SubscriptionStatus.TRIAL,
          end_date: LessThan(now),
        },
        {
          status: Status.ACTIVE,
          sub_status: SubscriptionStatus.ACTIVE,
          end_date: LessThan(now),
        },
      ],
    });
    for (const sub of toGrace) {
      const graceEnd = new Date(now);
      graceEnd.setDate(graceEnd.getDate() + this.graceDays);
      sub.sub_status = SubscriptionStatus.GRACE;
      sub.grace_period_ends_at = graceEnd;
      await this.subRepo.save(sub);

      const planName = await this.resolvePlanName(sub.plan_id);
      await this.billingNotification
        .sendSubscriptionExpiredNotice(sub, planName)
        .catch((err: Error) =>
          this.logger.warn(
            `Expiry notice failed for sub ${sub.id}: ${err.message}`,
          ),
        );
      this.logger.log(`Sub ${sub.id} → GRACE (org ${sub.organization_id})`);
    }

    const graceToExpired = await this.subRepo.find({
      where: {
        status: Status.ACTIVE,
        sub_status: SubscriptionStatus.GRACE,
        grace_period_ends_at: LessThan(now),
      },
    });
    for (const sub of graceToExpired) {
      sub.sub_status = SubscriptionStatus.EXPIRED;
      await this.subRepo.save(sub);
      this.logger.log(`Sub ${sub.id} → EXPIRED (org ${sub.organization_id})`);
    }

    const overdueInvoices = await this.invoiceRepo.findPendingPastDue(now);
    for (const inv of overdueInvoices) {
      inv.invoice_status = InvoiceStatus.OVERDUE;
      await this.invoiceRepo.save(inv);
      await this.billingNotification
        .sendInvoiceEmail(inv, { isReminder: true })
        .catch((err: Error) =>
          this.logger.warn(
            `Overdue invoice email failed for ${inv.invoice_number}: ${err.message}`,
          ),
        );
      this.logger.log(`Invoice ${inv.invoice_number} → OVERDUE`);
    }
  }

  private async resolvePlanName(planId: string): Promise<string> {
    const plan = await this.planRepo.findOne({ where: { id: planId } });
    return plan?.name ?? 'Current';
  }
}
