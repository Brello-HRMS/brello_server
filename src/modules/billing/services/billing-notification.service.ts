import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { NotificationService } from '../../notification/services/notification.service';
import { NotificationType } from '../../../common/enums/notification-type.enum';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';
import { Status } from '../../../common/enums';
import { Organization } from '../../organization/entities/organization.entity';
import { OrganizationSubscription } from '../../plan/entities/organization-subscription.entity';
import { UserRoleMap } from '../../rbac/entities/user-role-map.entity';
import { User } from '../../user/entities/user.entity';
import { BillingCycle } from '../../plan/entities/plan.entity';
import { Invoice, InvoiceStatus } from '../entities/invoice.entity';
import { BillingProfileService } from './billing-profile.service';
import { InvoicePdfService } from './invoice-pdf.service';

interface BillingRecipient {
  email: string;
  userId?: string;
}

@Injectable()
export class BillingNotificationService {
  private readonly logger = new Logger(BillingNotificationService.name);
  private readonly frontendUrl: string;

  constructor(
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization>,
    @InjectRepository(UserRoleMap)
    private readonly userRoleMapRepo: Repository<UserRoleMap>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly billingProfileService: BillingProfileService,
    private readonly pdfService: InvoicePdfService,
    private readonly notificationService: NotificationService,
    private readonly config: ConfigService,
  ) {
    this.frontendUrl =
      this.config.get<string>('billing.FRONTEND_URL') ||
      'http://localhost:5173';
  }

  async sendInvoiceEmail(
    invoice: Invoice,
    opts?: {
      recipientEmail?: string;
      isReminder?: boolean;
      throwOnError?: boolean;
    },
  ): Promise<{ sentTo: string[] }> {
    const orgName = await this.getOrganizationName(invoice.organization_id);
    const recipients = await this.resolveRecipients(
      invoice.organization_id,
      opts?.recipientEmail,
    );

    if (recipients.length === 0) {
      if (opts?.throwOnError) {
        throw new BadRequestException(
          'No billing email or admin recipient found for this organization.',
        );
      }
      this.logger.warn(
        `No billing recipients found for org ${invoice.organization_id} (invoice ${invoice.invoice_number})`,
      );
      return { sentTo: [] };
    }

    let pdfAttachment:
      | { filename: string; content: string; encoding: string }
      | undefined;
    try {
      const buf = await this.pdfService.renderBuffer(invoice);
      pdfAttachment = {
        filename: `${invoice.invoice_number}.pdf`,
        content: buf.toString('base64'),
        encoding: 'base64',
      };
    } catch (err) {
      this.logger.warn(
        `Could not render PDF attachment for ${invoice.invoice_number}: ${(err as Error).message}`,
      );
    }

    const invoiceUrl = `${this.frontendUrl}/billing/invoice?id=${invoice.id}`;
    const dueDate = formatDate(invoice.due_date);
    const period = `${formatDate(invoice.billing_period_start)} – ${formatDate(invoice.billing_period_end)}`;
    const isOverdue = invoice.invoice_status === InvoiceStatus.OVERDUE;
    const prefix = isOverdue
      ? 'Overdue Reminder: '
      : opts?.isReminder
        ? 'Reminder: '
        : '';
    const title = `${prefix}Invoice ${invoice.invoice_number} for ${invoice.plan_name_snapshot} (${formatMoney(invoice.total)})`;
    const message = isOverdue
      ? `Invoice ${invoice.invoice_number} for ${invoice.plan_name_snapshot} (${invoice.billing_cycle}) totaling ${formatMoney(invoice.total)} was due on ${dueDate} and is now overdue. Please pay immediately at ${invoiceUrl} to avoid service interruption.`
      : `Invoice ${invoice.invoice_number} for ${invoice.plan_name_snapshot} (${invoice.billing_cycle}) totaling ${formatMoney(invoice.total)} is due on ${dueDate}.`;
    const eventType = isOverdue
      ? NotificationEventType.BILLING_INVOICE_OVERDUE
      : NotificationEventType.BILLING_INVOICE_SENT;

    const sentTo: string[] = [];

    for (const recipient of recipients) {
      try {
        await this.notificationService.send({
          user_id: recipient.userId,
          target_email: recipient.email,
          organization_id: invoice.organization_id,
          event_type: eventType,
          type: NotificationType.EMAIL,
          title,
          message,
          attachments: pdfAttachment ? [pdfAttachment] : undefined,
          metadata: {
            template: 'billing-invoice',
            organizationName: orgName,
            invoiceNumber: invoice.invoice_number,
            planName: invoice.plan_name_snapshot,
            billingCycle: String(invoice.billing_cycle),
            billingPeriod: period,
            employeeCount: invoice.employee_count_snapshot,
            subtotal: formatMoney(invoice.subtotal),
            gstAmount: formatMoney(invoice.gst_amount),
            total: formatMoney(invoice.total),
            dueDate,
            invoiceStatus: invoice.invoice_status,
            invoiceUrl,
          },
        });
        sentTo.push(recipient.email);

        if (recipient.userId && !opts?.recipientEmail) {
          await this.notificationService.send({
            user_id: recipient.userId,
            organization_id: invoice.organization_id,
            event_type: eventType,
            type: NotificationType.IN_APP,
            title,
            message,
            metadata: {
              invoiceId: invoice.id,
              invoiceNumber: invoice.invoice_number,
              actionUrl: `/billing/invoice?id=${invoice.id}`,
            },
          });
        }
      } catch (err) {
        this.logger.error(
          `Failed sending invoice ${invoice.invoice_number} to ${recipient.email}: ${(err as Error).message}`,
        );
        if (opts?.throwOnError) throw err;
      }
    }

    return { sentTo };
  }

  async sendPlanExpiryReminder(
    sub: OrganizationSubscription,
    planName: string,
    daysRemaining: number,
  ): Promise<void> {
    const orgName = await this.getOrganizationName(sub.organization_id);
    const recipients = await this.resolveRecipients(sub.organization_id);
    if (recipients.length === 0) return;

    const expiryDate = sub.end_date ? formatDate(sub.end_date) : 'soon';
    const billingUrl = `${this.frontendUrl}/billing/plan`;
    const isTrial = sub.is_trial;
    const timeframe =
      daysRemaining <= 0
        ? 'today'
        : daysRemaining === 1
          ? 'in 1 day'
          : `in ${daysRemaining} days`;

    const title = isTrial
      ? `Your Brello trial ends ${timeframe}`
      : `Your ${planName} plan expires ${timeframe}`;
    const message = isTrial
      ? `Your ${orgName} trial expires on ${expiryDate}. Upgrade to a paid plan to keep access.`
      : `Your ${planName} subscription for ${orgName} expires on ${expiryDate}. Please renew your plan to avoid interruption.`;

    for (const recipient of recipients) {
      try {
        await this.notificationService.send({
          user_id: recipient.userId,
          target_email: recipient.email,
          organization_id: sub.organization_id,
          event_type: isTrial
            ? NotificationEventType.BILLING_TRIAL_REMINDER
            : NotificationEventType.BILLING_PLAN_EXPIRY_REMINDER,
          type: NotificationType.EMAIL,
          title,
          message,
          metadata: isTrial
            ? {
                template: 'trial-reminder',
                organizationName: orgName,
                daysRemaining,
                trialEndDate: expiryDate,
                upgradeUrl: billingUrl,
              }
            : {
                template: 'plan-expiry-reminder',
                organizationName: orgName,
                planName,
                daysRemaining,
                expiryDate,
                billingUrl,
              },
        });

        if (recipient.userId) {
          await this.notificationService.send({
            user_id: recipient.userId,
            organization_id: sub.organization_id,
            event_type: isTrial
              ? NotificationEventType.BILLING_TRIAL_REMINDER
              : NotificationEventType.BILLING_PLAN_EXPIRY_REMINDER,
            type: NotificationType.IN_APP,
            title,
            message,
            metadata: { actionUrl: '/billing/plan', daysRemaining },
          });
        }
      } catch (err) {
        this.logger.error(
          `Failed sending expiry reminder to ${recipient.email}: ${(err as Error).message}`,
        );
      }
    }
  }

  async sendGracePeriodNotice(
    sub: OrganizationSubscription,
    planName: string,
  ): Promise<void> {
    const orgName = await this.getOrganizationName(sub.organization_id);
    const recipients = await this.resolveRecipients(sub.organization_id);
    if (recipients.length === 0) return;

    const graceUntil = sub.grace_period_ends_at
      ? formatDate(sub.grace_period_ends_at)
      : 'soon';
    const title = `Action required: ${planName} plan entered grace period`;
    const bodyText = `Your ${planName} subscription has passed its expiry date and is now in a grace period until ${graceUntil}. Please renew or pay your open invoice before ${graceUntil} to prevent service suspension.`;

    await this.sendStatusNoticeToRecipients(recipients, {
      organizationId: sub.organization_id,
      eventType: NotificationEventType.BILLING_GRACE_PERIOD,
      title,
      headingText: 'Your plan is in grace period',
      orgName,
      bodyText,
      ctaLabel: 'Renew Subscription',
      ctaUrl: `${this.frontendUrl}/billing/plan`,
      actionUrl: '/billing/plan',
    });
  }

  async sendSubscriptionExpiredNotice(
    sub: OrganizationSubscription,
    planName: string,
  ): Promise<void> {
    const orgName = await this.getOrganizationName(sub.organization_id);
    const recipients = await this.resolveRecipients(sub.organization_id);
    if (recipients.length === 0) return;

    const title = `Your ${planName} subscription has expired`;
    const bodyText = `The ${planName} subscription and grace period for ${orgName} have expired. Please choose a plan or pay your pending invoice to restore full access.`;

    await this.sendStatusNoticeToRecipients(recipients, {
      organizationId: sub.organization_id,
      eventType: NotificationEventType.BILLING_SUBSCRIPTION_EXPIRED,
      title,
      headingText: 'Subscription expired',
      orgName,
      bodyText,
      ctaLabel: 'Restore Subscription',
      ctaUrl: `${this.frontendUrl}/billing/plan`,
      actionUrl: '/billing/plan',
    });
  }

  async sendSubscriptionCancelledNotice(
    sub: OrganizationSubscription,
    planName: string,
  ): Promise<void> {
    const orgName = await this.getOrganizationName(sub.organization_id);
    const recipients = await this.resolveRecipients(sub.organization_id);
    if (recipients.length === 0) return;

    const title = `Your ${planName} subscription has been cancelled`;
    const bodyText = `The ${planName} subscription for ${orgName} has been cancelled. Any unpaid open invoices have been voided. You can re-subscribe anytime from the Billing page.`;

    await this.sendStatusNoticeToRecipients(recipients, {
      organizationId: sub.organization_id,
      eventType: NotificationEventType.BILLING_SUBSCRIPTION_CANCELLED,
      title,
      headingText: 'Subscription cancelled',
      orgName,
      bodyText,
      ctaLabel: 'View Plans',
      ctaUrl: `${this.frontendUrl}/billing/plan`,
      actionUrl: '/billing/plan',
    });
  }

  async sendPaymentSuccessReceipt(
    invoice: Invoice,
    nextRenewalDate: Date | null,
  ): Promise<void> {
    const orgName = await this.getOrganizationName(invoice.organization_id);
    const recipients = await this.resolveRecipients(invoice.organization_id);
    if (recipients.length === 0) return;

    const renewalText = nextRenewalDate
      ? ` Your next renewal date is ${formatDate(nextRenewalDate)}.`
      : '';
    const title = `Payment received for ${invoice.invoice_number} (${formatMoney(invoice.total)})`;
    const bodyText = `Thank you! Your payment of ${formatMoney(invoice.total)} for ${invoice.plan_name_snapshot} (${invoice.billing_cycle}) has been confirmed.${renewalText}`;

    await this.sendStatusNoticeToRecipients(recipients, {
      organizationId: invoice.organization_id,
      eventType: NotificationEventType.BILLING_PAYMENT_SUCCESS,
      title,
      headingText: 'Payment confirmed',
      orgName,
      bodyText,
      ctaLabel: 'View Invoices',
      ctaUrl: `${this.frontendUrl}/billing/invoice?id=${invoice.id}`,
      actionUrl: `/billing/invoice?id=${invoice.id}`,
    });
  }

  async sendPaymentFailedNotice(
    invoice: Invoice,
    failureReason?: string | null,
  ): Promise<void> {
    const orgName = await this.getOrganizationName(invoice.organization_id);
    const recipients = await this.resolveRecipients(invoice.organization_id);
    if (recipients.length === 0) return;

    const reasonText = failureReason ? ` Reason: ${failureReason}.` : '';
    const retryUrl = `${this.frontendUrl}/billing/invoice?id=${invoice.id}`;
    const title = `Payment failed for ${invoice.invoice_number} (${formatMoney(invoice.total)})`;
    const bodyText = `Your payment attempt of ${formatMoney(invoice.total)} for ${invoice.plan_name_snapshot} (${invoice.billing_cycle}) did not go through.${reasonText} Please retry payment to keep your subscription uninterrupted.`;

    await this.sendStatusNoticeToRecipients(recipients, {
      organizationId: invoice.organization_id,
      eventType: NotificationEventType.BILLING_PAYMENT_FAILED,
      title,
      headingText: 'Payment failed',
      orgName,
      bodyText,
      ctaLabel: 'Retry Payment',
      ctaUrl: retryUrl,
      actionUrl: `/billing/invoice?id=${invoice.id}`,
    });
  }

  async sendScheduledPlanChangeNotice(
    sub: OrganizationSubscription,
    targetPlanName: string,
    targetCycle: BillingCycle | string,
  ): Promise<void> {
    const orgName = await this.getOrganizationName(sub.organization_id);
    const recipients = await this.resolveRecipients(sub.organization_id);
    if (recipients.length === 0) return;

    const effectiveText = sub.end_date
      ? ` on ${formatDate(sub.end_date)}`
      : ' at the end of your current billing cycle';
    const title = `Plan change scheduled: ${targetPlanName} (${targetCycle})`;
    const bodyText = `Your subscription for ${orgName} is scheduled to switch to the ${targetPlanName} (${targetCycle}) plan${effectiveText}. Your current plan remains active until then.`;

    await this.sendStatusNoticeToRecipients(recipients, {
      organizationId: sub.organization_id,
      eventType: NotificationEventType.BILLING_PLAN_CHANGE_SCHEDULED,
      title,
      headingText: 'Plan change scheduled',
      orgName,
      bodyText,
      ctaLabel: 'View Plan Details',
      ctaUrl: `${this.frontendUrl}/billing/plan`,
      actionUrl: '/billing/plan',
    });
  }

  async sendPendingChangeCancelledNotice(
    sub: OrganizationSubscription,
    currentPlanName: string,
    cancelledPlanName?: string | null,
  ): Promise<void> {
    const orgName = await this.getOrganizationName(sub.organization_id);
    const recipients = await this.resolveRecipients(sub.organization_id);
    if (recipients.length === 0) return;

    const cancelledLabel = cancelledPlanName ? ` to ${cancelledPlanName}` : '';
    const title = 'Scheduled plan change cancelled';
    const bodyText = `The scheduled plan change${cancelledLabel} for ${orgName} has been cancelled. Your organization remains on the ${currentPlanName} (${sub.billing_cycle}) plan.`;

    await this.sendStatusNoticeToRecipients(recipients, {
      organizationId: sub.organization_id,
      eventType: NotificationEventType.BILLING_PLAN_CHANGE_CANCELLED,
      title,
      headingText: 'Scheduled plan change cancelled',
      orgName,
      bodyText,
      ctaLabel: 'Manage Subscription',
      ctaUrl: `${this.frontendUrl}/billing/plan`,
      actionUrl: '/billing/plan',
    });
  }

  private async sendStatusNoticeToRecipients(
    recipients: BillingRecipient[],
    args: {
      organizationId: string;
      eventType: NotificationEventType;
      title: string;
      headingText: string;
      orgName: string;
      bodyText: string;
      ctaLabel: string;
      ctaUrl: string;
      actionUrl: string;
    },
  ): Promise<void> {
    for (const recipient of recipients) {
      try {
        await this.notificationService.send({
          user_id: recipient.userId,
          target_email: recipient.email,
          organization_id: args.organizationId,
          event_type: args.eventType,
          type: NotificationType.EMAIL,
          title: args.title,
          message: args.bodyText,
          metadata: {
            template: 'billing-status-notice',
            previewText: args.title,
            headingText: args.headingText,
            organizationName: args.orgName,
            bodyText: args.bodyText,
            ctaLabel: args.ctaLabel,
            ctaUrl: args.ctaUrl,
          },
        });

        if (recipient.userId) {
          await this.notificationService.send({
            user_id: recipient.userId,
            organization_id: args.organizationId,
            event_type: args.eventType,
            type: NotificationType.IN_APP,
            title: args.title,
            message: args.bodyText,
            metadata: { actionUrl: args.actionUrl },
          });
        }
      } catch (err) {
        this.logger.error(
          `Failed sending ${args.eventType} to ${recipient.email}: ${(err as Error).message}`,
        );
      }
    }
  }

  async resolveRecipients(
    organizationId: string,
    explicitEmail?: string,
  ): Promise<BillingRecipient[]> {
    if (explicitEmail?.trim()) {
      return [{ email: explicitEmail.trim().toLowerCase() }];
    }

    const byEmail = new Map<string, BillingRecipient>();

    // 1. Billing profile email (primary billing contact)
    try {
      const profile =
        await this.billingProfileService.getOrCreate(organizationId);
      if (profile?.billing_email?.trim()) {
        const email = profile.billing_email.trim().toLowerCase();
        byEmail.set(email, { email });
      }
    } catch (err) {
      this.logger.warn(
        `Could not load billing profile for org ${organizationId}: ${(err as Error).message}`,
      );
    }

    // 2. Org ADMIN-app users (avoid emailing regular employees)
    const adminRows = await this.userRoleMapRepo
      .createQueryBuilder('urm')
      .innerJoin('urm.role', 'role')
      .innerJoin('role.app', 'app')
      .innerJoin('urm.user', 'u')
      .select('u.id', 'userId')
      .addSelect('u.email', 'email')
      .where('urm.organization_id = :organizationId', { organizationId })
      .andWhere('role.status = :status', { status: Status.ACTIVE })
      .andWhere('u.status = :status', { status: Status.ACTIVE })
      .andWhere('app.name = :appName', { appName: 'ADMIN' })
      .getRawMany<{ userId: string; email: string }>();

    for (const row of adminRows) {
      if (!row.email) continue;
      const email = row.email.trim().toLowerCase();
      if (!byEmail.has(email)) {
        byEmail.set(email, { email, userId: row.userId });
      } else if (!byEmail.get(email)!.userId) {
        byEmail.get(email)!.userId = row.userId;
      }
    }

    // 3. Fallback: any active user in org if no ADMIN role rows exist
    if (byEmail.size === 0) {
      const users = await this.userRepo.find({
        where: { organization_id: organizationId, status: Status.ACTIVE },
        take: 5,
      });
      for (const u of users) {
        if (!u.email) continue;
        const email = u.email.trim().toLowerCase();
        if (!byEmail.has(email)) {
          byEmail.set(email, { email, userId: u.id });
        }
      }
    }

    return [...byEmail.values()];
  }

  private async getOrganizationName(organizationId: string): Promise<string> {
    try {
      const org = await this.orgRepo.findOne({
        where: { id: organizationId, status: Status.ACTIVE },
      });
      if (org?.name) return org.name;
    } catch {
      // ignore
    }
    return 'Your organization';
  }
}

function formatDate(d: Date | string): string {
  return new Date(d).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatMoney(n: number | string): string {
  return `₹${Number(n).toFixed(2)}`;
}
