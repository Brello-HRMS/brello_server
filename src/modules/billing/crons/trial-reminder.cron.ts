import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, Repository } from 'typeorm';
import {
  OrganizationSubscription,
  SubscriptionStatus,
} from '../../plan/entities/organization-subscription.entity';
import { Plan } from '../../plan/entities/plan.entity';
import { BillingNotificationService } from '../services/billing-notification.service';
import { Status } from 'src/common/enums';
import { RunOnce } from '../../../common/cron/run-once.decorator';

const REMINDER_OFFSETS_DAYS = [3, 1];

@Injectable()
export class TrialReminderCron {
  private readonly logger = new Logger(TrialReminderCron.name);
  private readonly sentKeys = new Set<string>();

  constructor(
    @InjectRepository(OrganizationSubscription)
    private readonly subRepo: Repository<OrganizationSubscription>,
    @InjectRepository(Plan)
    private readonly planRepo: Repository<Plan>,
    private readonly billingNotification: BillingNotificationService,
  ) {}

  // Daily 09:00 server time. Sends expiry reminder emails for both TRIAL and
  // ACTIVE subscriptions at T-3 and T-1 days before expiry.
  @Cron('0 0 9 * * *')
  @RunOnce('TrialReminderCron.run')
  async run(): Promise<void> {
    const todayKey = new Date().toISOString().slice(0, 10);

    for (const offset of REMINDER_OFFSETS_DAYS) {
      const target = new Date();
      target.setDate(target.getDate() + offset);
      const dayStart = startOfDay(target);
      const dayEnd = endOfDay(target);

      const subs = await this.subRepo.find({
        where: [
          {
            status: Status.ACTIVE,
            sub_status: SubscriptionStatus.TRIAL,
            end_date: Between(dayStart, dayEnd),
          },
          {
            status: Status.ACTIVE,
            sub_status: SubscriptionStatus.ACTIVE,
            end_date: Between(dayStart, dayEnd),
          },
        ],
      });

      for (const sub of subs) {
        const dedupeKey = `${todayKey}:${sub.id}:${offset}`;
        if (this.sentKeys.has(dedupeKey)) continue;
        this.sentKeys.add(dedupeKey);

        const plan = await this.planRepo.findOne({
          where: { id: sub.plan_id },
        });
        const planName = plan?.name ?? 'Current';

        this.logger.log(
          `${sub.is_trial ? 'Trial' : 'Plan'} expiry reminder T-${offset} for org ${sub.organization_id}`,
        );

        await this.billingNotification
          .sendPlanExpiryReminder(sub, planName, offset)
          .catch((err: Error) =>
            this.logger.warn(
              `Expiry reminder failed for sub ${sub.id}: ${err.message}`,
            ),
          );
      }
    }
  }
}

function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function endOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(23, 59, 59, 999);
  return x;
}
