import {
  Injectable,
  BadRequestException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { OrganizationSubscriptionRepository } from '../../plan/repositories/organization-subscription.repository';
import { PlanRepository } from '../../plan/repositories/plan.repository';
import { Plan, BillingCycle } from '../../plan/entities/plan.entity';
import {
  OrganizationSubscription,
  SubscriptionStatus,
} from '../../plan/entities/organization-subscription.entity';
import { InvoiceService } from './invoice.service';
import { Invoice, InvoiceStatus } from '../entities/invoice.entity';
import { InvoiceRepository } from '../repositories/invoice.repository';
import { PaymentRepository } from '../repositories/payment.repository';
import { RazorpayService } from './razorpay.service';
import { BillingNotificationService } from './billing-notification.service';
import { Status } from 'src/common/enums';
import { AuditContextService } from '../../audit/services/audit-context.service';

export type ChangeApplied = 'immediate' | 'next_cycle';

export interface ChangePlanResult {
  subscription: OrganizationSubscription;
  invoice: Invoice | null;
  applied: ChangeApplied;
}

@Injectable()
export class SubscriptionBillingService {
  private readonly logger = new Logger(SubscriptionBillingService.name);

  constructor(
    @InjectRepository(OrganizationSubscription)
    private readonly subOrm: Repository<OrganizationSubscription>,
    private readonly subRepo: OrganizationSubscriptionRepository,
    private readonly planRepo: PlanRepository,
    private readonly invoiceRepo: InvoiceRepository,
    private readonly paymentRepo: PaymentRepository,
    private readonly razorpay: RazorpayService,
    private readonly invoiceService: InvoiceService,
    private readonly billingNotification: BillingNotificationService,
    private readonly auditContext: AuditContextService,
  ) {}

  async getActiveForOrg(
    organizationId: string,
  ): Promise<OrganizationSubscription | null> {
    return this.subRepo.findActiveByOrganization(organizationId);
  }

  async changePlan(args: {
    organizationId: string;
    enterpriseId: string | null;
    newPlanId: string;
    newCycle: BillingCycle;
  }): Promise<ChangePlanResult> {
    const current = await this.subRepo.findLatestByOrganization(
      args.organizationId,
    );
    if (current) {
      this.auditContext.setPreValue(
        current as unknown as Record<string, unknown>,
      );
    }

    const newPlan = await this.planRepo.findOneById(args.newPlanId);
    if (!newPlan) throw new NotFoundException('Plan not found');

    const currentPlan = current
      ? await this.planRepo.findOneById(current.plan_id).catch(() => null)
      : null;

    const isActivePaid =
      !!current &&
      current.sub_status === SubscriptionStatus.ACTIVE &&
      !current.is_trial;

    if (
      isActivePaid &&
      currentPlan &&
      newPlan.id === currentPlan.id &&
      args.newCycle === current.billing_cycle
    ) {
      throw new BadRequestException(
        'Already on this plan and billing cycle',
      );
    }

    const isImmediate = this.shouldApplyImmediately(
      current,
      currentPlan,
      newPlan,
      args.newCycle,
    );

    if (!isImmediate && current) {
      if (
        current.pending_plan_id === newPlan.id &&
        current.pending_billing_cycle === args.newCycle
      ) {
        throw new BadRequestException(
          'This plan change is already scheduled for your next renewal',
        );
      }
      // Downgrade (tier-down or cycle-down) — defer to next renewal.
      current.pending_plan_id = newPlan.id;
      current.pending_billing_cycle = args.newCycle;
      await this.subOrm.save(current);
      await this.safeNotify(() =>
        this.billingNotification.sendScheduledPlanChangeNotice(
          current,
          newPlan.name,
          args.newCycle,
        ),
      );
      return { subscription: current, invoice: null, applied: 'next_cycle' };
    }

    // Immediate path (upgrade, trial conversion, grace/expired/cancelled reactivation):
    // Keep any currently active/trial subscription intact until the invoice is paid,
    // or create an unpaid subscription record when none/cancelled exists.
    const now = new Date();
    const periodStart = now;
    const periodEnd = addCycle(periodStart, args.newCycle);

    // If an open invoice already exists for the exact same target plan & cycle
    // (e.g. user clicked Pay/Renew again), reuse it instead of creating duplicates.
    const openInvoices = await this.invoiceRepo.findOpenForOrg(
      args.organizationId,
    );
    const matchingOpen = openInvoices.find(
      (inv) =>
        inv.plan_id_snapshot === newPlan.id &&
        inv.billing_cycle === args.newCycle,
    );

    if (matchingOpen && current && current.sub_status !== SubscriptionStatus.CANCELLED) {
      if (current.pending_plan_id || current.pending_billing_cycle) {
        current.pending_plan_id = null;
        current.pending_billing_cycle = null;
        await this.subOrm.save(current);
      }
      return {
        subscription: current,
        invoice: matchingOpen,
        applied: 'immediate',
      };
    }

    // Supersede any other unpaid open invoices + cancel open Razorpay payment links.
    await this.cancelOpenInvoicesAndLinks(args.organizationId);

    let targetSub: OrganizationSubscription;
    if (!current || current.sub_status === SubscriptionStatus.CANCELLED) {
      const created = this.subOrm.create({
        organization_id: args.organizationId,
        enterprise_id: args.enterpriseId ?? undefined,
        plan_id: newPlan.id,
        billing_cycle: args.newCycle,
        is_trial: false,
        sub_status: SubscriptionStatus.EXPIRED,
        start_date: now,
        end_date: now,
        next_renewal_date: null,
        status: Status.ACTIVE,
      } as Partial<OrganizationSubscription>);
      targetSub = (await this.subOrm.save(
        created,
      )) as OrganizationSubscription;
    } else {
      if (current.pending_plan_id || current.pending_billing_cycle) {
        current.pending_plan_id = null;
        current.pending_billing_cycle = null;
        await this.subOrm.save(current);
      }
      targetSub = current;
    }

    const invoice = await this.invoiceService.generate({
      subscription: targetSub,
      plan: newPlan,
      billingCycle: args.newCycle,
      organizationId: args.organizationId,
      enterpriseId: args.enterpriseId,
      periodStart,
      periodEnd,
    });

    // Zero-rupee invoices (e.g. Free plan or 0 active seats) cannot be charged via Razorpay;
    // mark paid and activate the plan immediately.
    if (Number(invoice.total) <= 0) {
      await this.invoiceService.markPaid(invoice);
      targetSub.plan_id = newPlan.id;
      targetSub.billing_cycle = args.newCycle;
      targetSub.sub_status = SubscriptionStatus.ACTIVE;
      targetSub.is_trial = false;
      targetSub.grace_period_ends_at = null;
      targetSub.pending_plan_id = null;
      targetSub.pending_billing_cycle = null;
      targetSub.start_date = periodStart;
      targetSub.end_date = periodEnd;
      targetSub.next_renewal_date = periodEnd;
      targetSub = (await this.subOrm.save(
        targetSub,
      )) as OrganizationSubscription;
    } else {
      await this.safeNotify(() =>
        this.billingNotification.sendInvoiceEmail(invoice),
      );
    }

    return { subscription: targetSub, invoice, applied: 'immediate' };
  }

  async cancelPendingChange(
    organizationId: string,
  ): Promise<OrganizationSubscription> {
    const current = await this.subRepo.findActiveByOrganization(organizationId);
    if (!current) throw new NotFoundException('No active subscription');
    if (!current.pending_plan_id && !current.pending_billing_cycle) {
      throw new BadRequestException('No pending change to cancel');
    }
    this.auditContext.setPreValue(
      current as unknown as Record<string, unknown>,
    );
    const prevPendingPlanId = current.pending_plan_id;
    current.pending_plan_id = null;
    current.pending_billing_cycle = null;
    const saved = await this.subOrm.save(current);

    const [currentPlan, cancelledPlan] = await Promise.all([
      this.planRepo.findOneById(saved.plan_id).catch(() => null),
      prevPendingPlanId
        ? this.planRepo.findOneById(prevPendingPlanId).catch(() => null)
        : Promise.resolve(null),
    ]);
    await this.safeNotify(() =>
      this.billingNotification.sendPendingChangeCancelledNotice(
        saved,
        currentPlan?.name ?? 'Current',
        cancelledPlan?.name ?? null,
      ),
    );

    return saved;
  }

  private shouldApplyImmediately(
    current: OrganizationSubscription | null,
    currentPlan: Plan | null,
    newPlan: Plan,
    newCycle: BillingCycle,
  ): boolean {
    if (
      !current ||
      current.sub_status === SubscriptionStatus.CANCELLED ||
      current.sub_status === SubscriptionStatus.EXPIRED ||
      current.sub_status === SubscriptionStatus.GRACE ||
      current.is_trial ||
      !currentPlan
    ) {
      return true;
    }

    const isHigherRank = newPlan.tier_rank > currentPlan.tier_rank;
    const isSameRankHigherPrice =
      newPlan.tier_rank === currentPlan.tier_rank &&
      newPlan.id !== currentPlan.id &&
      Number(newPlan.price) > Number(currentPlan.price);
    const isCycleUpgrade =
      newPlan.id === currentPlan.id &&
      newCycle === BillingCycle.ANNUAL &&
      current.billing_cycle === BillingCycle.MONTHLY;

    return isHigherRank || isSameRankHigherPrice || isCycleUpgrade;
  }

  private async cancelOpenInvoicesAndLinks(
    organizationId: string,
  ): Promise<void> {
    const cancelled = await this.invoiceRepo.cancelOpenForOrg(organizationId);
    if (cancelled.length === 0) return;

    const cancelledIds = cancelled.map((i) => i.id);
    const openLinks = await this.paymentRepo.findInitiatedLinksForInvoices(
      cancelledIds,
    );
    for (const p of openLinks) {
      if (p.razorpay_payment_link_id) {
        await this.razorpay.cancelPaymentLink(p.razorpay_payment_link_id);
      }
    }
  }

  private async safeNotify(fn: () => Promise<unknown>): Promise<void> {
    try {
      await fn();
    } catch (err) {
      this.logger.warn(
        `Billing notification failed (non-fatal): ${(err as Error).message}`,
      );
    }
  }
}

function addCycle(base: Date, cycle: BillingCycle): Date {
  const d = new Date(base);
  if (cycle === BillingCycle.ANNUAL) {
    d.setFullYear(d.getFullYear() + 1);
  } else {
    d.setMonth(d.getMonth() + 1);
  }
  return d;
}
