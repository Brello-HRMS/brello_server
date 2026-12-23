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
import { InvoiceService, InvoiceQuote } from './invoice.service';
import { Invoice } from '../entities/invoice.entity';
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

export interface RenewResult {
  subscription: OrganizationSubscription;
  invoice: Invoice;
  /** True when an unpaid renewal invoice already existed and was returned as-is. */
  reused: boolean;
  period_start: Date;
  period_end: Date;
}

/**
 * Exact amounts for a plan change or renewal, computed the same way the
 * invoice would be — nothing is created.
 */
export interface BillingPreview extends InvoiceQuote {
  kind: 'change' | 'renewal';
  /** immediate = invoiced now; next_cycle = scheduled, nothing charged today. */
  applied: ChangeApplied;
  plan: { id: string; name: string };
  billing_cycle: BillingCycle;
  period_start: Date;
  period_end: Date;
  /**
   * Brello bills per employee for a full period and does not prorate: an
   * immediate change starts a new full period on payment. Always 0, kept so
   * the client can show the line explicitly.
   */
  proration_amount: number;
  /** Amount due today (0 for a scheduled change). */
  amount_due_now: number;
  /** An unpaid invoice for exactly this change that will be reused. */
  existing_invoice_id: string | null;
}

interface ResolvedChange {
  current: OrganizationSubscription | null;
  newPlan: Plan;
  isImmediate: boolean;
}

interface ResolvedRenewal {
  current: OrganizationSubscription;
  plan: Plan;
  cycle: BillingCycle;
  periodStart: Date;
  periodEnd: Date;
  /** The current paid period is still running; the renewal continues it. */
  continuesCurrentPeriod: boolean;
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

  /**
   * Validates a proposed plan change and decides whether it applies now
   * (invoiced) or at the next renewal. Shared by changePlan and previewChange
   * so the preview rejects exactly what the change would reject.
   */
  private async resolveChange(args: {
    organizationId: string;
    newPlanId: string;
    newCycle: BillingCycle;
  }): Promise<ResolvedChange> {
    const current = await this.subRepo.findLatestByOrganization(
      args.organizationId,
    );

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
        'Already on this plan and billing cycle. Use renew to extend it.',
      );
    }

    const isImmediate = this.shouldApplyImmediately(
      current,
      currentPlan,
      newPlan,
      args.newCycle,
    );

    if (
      !isImmediate &&
      current &&
      current.pending_plan_id === newPlan.id &&
      current.pending_billing_cycle === args.newCycle
    ) {
      throw new BadRequestException(
        'This plan change is already scheduled for your next renewal',
      );
    }

    return { current, newPlan, isImmediate };
  }

  async previewChange(args: {
    organizationId: string;
    newPlanId: string;
    newCycle: BillingCycle;
  }): Promise<BillingPreview> {
    const { current, newPlan, isImmediate } = await this.resolveChange(args);

    if (!isImmediate && current) {
      const periodStart = current.end_date
        ? new Date(current.end_date)
        : new Date();
      const quote = await this.invoiceService.quote({
        organizationId: args.organizationId,
        plan: newPlan,
        billingCycle: args.newCycle,
      });
      return {
        kind: 'change',
        applied: 'next_cycle',
        plan: { id: newPlan.id, name: newPlan.name },
        billing_cycle: args.newCycle,
        period_start: periodStart,
        period_end: addCycle(periodStart, args.newCycle),
        ...quote,
        proration_amount: 0,
        amount_due_now: 0,
        existing_invoice_id: null,
      };
    }

    const openInvoices = await this.invoiceRepo.findOpenForOrg(
      args.organizationId,
    );
    const matchingOpen =
      current && current.sub_status !== SubscriptionStatus.CANCELLED
        ? openInvoices.find(
            (inv) =>
              inv.plan_id_snapshot === newPlan.id &&
              inv.billing_cycle === args.newCycle,
          )
        : undefined;
    if (matchingOpen) {
      return {
        kind: 'change',
        applied: 'immediate',
        ...this.previewFromInvoice(matchingOpen, newPlan),
      };
    }

    const periodStart = new Date();
    const quote = await this.invoiceService.quote({
      organizationId: args.organizationId,
      plan: newPlan,
      billingCycle: args.newCycle,
    });
    return {
      kind: 'change',
      applied: 'immediate',
      plan: { id: newPlan.id, name: newPlan.name },
      billing_cycle: args.newCycle,
      period_start: periodStart,
      period_end: addCycle(periodStart, args.newCycle),
      ...quote,
      proration_amount: 0,
      amount_due_now: quote.total,
      existing_invoice_id: null,
    };
  }

  async changePlan(args: {
    organizationId: string;
    enterpriseId: string | null;
    newPlanId: string;
    newCycle: BillingCycle;
  }): Promise<ChangePlanResult> {
    const { current, newPlan, isImmediate } = await this.resolveChange(args);
    if (current) {
      this.auditContext.setPreValue(
        current as unknown as Record<string, unknown>,
      );
    }

    if (!isImmediate && current) {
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

    if (
      matchingOpen &&
      current &&
      current.sub_status !== SubscriptionStatus.CANCELLED
    ) {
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
      targetSub = await this.subOrm.save(created);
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
      targetSub = await this.subOrm.save(targetSub);
    } else {
      await this.safeNotify(() =>
        this.billingNotification.sendInvoiceEmail(invoice),
      );
    }

    return { subscription: targetSub, invoice, applied: 'immediate' };
  }

  /**
   * What a renewal would be for: the scheduled plan/cycle if a change is
   * pending (it takes effect at renewal), else the current plan and cycle.
   * The new period starts where the current one ends while it is still
   * running, otherwise today (grace, expired, trial activation).
   */
  private async resolveRenewal(
    organizationId: string,
  ): Promise<ResolvedRenewal> {
    const current = await this.subRepo.findLatestByOrganization(organizationId);
    if (!current || current.sub_status === SubscriptionStatus.CANCELLED) {
      throw new BadRequestException(
        'There is no subscription to renew. Choose a plan instead.',
      );
    }

    const planId = current.pending_plan_id ?? current.plan_id;
    const cycle = current.pending_billing_cycle ?? current.billing_cycle;
    const plan = await this.planRepo.findOneById(planId).catch(() => null);
    if (!plan) {
      throw new BadRequestException(
        'Your plan is no longer available. Choose a plan instead.',
      );
    }

    const now = new Date();
    const isRunning =
      current.sub_status === SubscriptionStatus.ACTIVE &&
      !current.is_trial &&
      !!current.end_date &&
      new Date(current.end_date) > now;
    const periodStart = isRunning ? new Date(current.end_date) : now;

    return {
      current,
      plan,
      cycle,
      periodStart,
      periodEnd: addCycle(periodStart, cycle),
      continuesCurrentPeriod: isRunning,
    };
  }

  private findOpenRenewalInvoice(
    openInvoices: Invoice[],
    r: ResolvedRenewal,
  ): Invoice | undefined {
    return openInvoices.find(
      (inv) =>
        inv.subscription_id === r.current.id &&
        inv.plan_id_snapshot === r.plan.id &&
        inv.billing_cycle === r.cycle,
    );
  }

  async previewRenewal(organizationId: string): Promise<BillingPreview> {
    const r = await this.resolveRenewal(organizationId);
    const open = this.findOpenRenewalInvoice(
      await this.invoiceRepo.findOpenForOrg(organizationId),
      r,
    );
    if (open) {
      return {
        kind: 'renewal',
        applied: 'immediate',
        ...this.previewFromInvoice(open, r.plan),
      };
    }
    const quote = await this.invoiceService.quote({
      organizationId,
      plan: r.plan,
      billingCycle: r.cycle,
    });
    return {
      kind: 'renewal',
      applied: 'immediate',
      plan: { id: r.plan.id, name: r.plan.name },
      billing_cycle: r.cycle,
      period_start: r.periodStart,
      period_end: r.periodEnd,
      ...quote,
      proration_amount: 0,
      amount_due_now: quote.total,
      existing_invoice_id: null,
    };
  }

  /**
   * Issues the invoice for the next period of the current plan (or the plan
   * scheduled for renewal). Idempotent: an unpaid renewal invoice is returned
   * instead of creating another. Paying it extends the subscription — see
   * PaymentService.renewSubscriptionForInvoice.
   */
  async renew(args: {
    organizationId: string;
    enterpriseId: string | null;
  }): Promise<RenewResult> {
    const r = await this.resolveRenewal(args.organizationId);
    this.auditContext.setPreValue(
      r.current as unknown as Record<string, unknown>,
    );

    const open = this.findOpenRenewalInvoice(
      await this.invoiceRepo.findOpenForOrg(args.organizationId),
      r,
    );
    if (open) {
      return {
        subscription: r.current,
        invoice: open,
        reused: true,
        period_start: open.billing_period_start,
        period_end: open.billing_period_end,
      };
    }

    // Any other unpaid invoice (e.g. an abandoned upgrade) is superseded.
    await this.cancelOpenInvoicesAndLinks(args.organizationId);

    const invoice = await this.invoiceService.generate({
      subscription: r.current,
      plan: r.plan,
      billingCycle: r.cycle,
      organizationId: args.organizationId,
      enterpriseId: args.enterpriseId,
      periodStart: r.periodStart,
      periodEnd: r.periodEnd,
      description: `${r.plan.name} Plan Users (${r.cycle}) — renewal`,
    });

    let subscription = r.current;
    if (Number(invoice.total) <= 0) {
      // Nothing to charge: extend straight away.
      await this.invoiceService.markPaid(invoice);
      subscription.plan_id = r.plan.id;
      subscription.billing_cycle = r.cycle;
      subscription.sub_status = SubscriptionStatus.ACTIVE;
      subscription.is_trial = false;
      subscription.grace_period_ends_at = null;
      subscription.pending_plan_id = null;
      subscription.pending_billing_cycle = null;
      if (!r.continuesCurrentPeriod) subscription.start_date = r.periodStart;
      subscription.end_date = r.periodEnd;
      subscription.next_renewal_date = r.periodEnd;
      subscription = await this.subOrm.save(subscription);
    } else {
      await this.safeNotify(() =>
        this.billingNotification.sendInvoiceEmail(invoice),
      );
    }

    return {
      subscription,
      invoice,
      reused: false,
      period_start: r.periodStart,
      period_end: r.periodEnd,
    };
  }

  private previewFromInvoice(
    inv: Invoice,
    plan: Plan,
  ): Omit<BillingPreview, 'kind' | 'applied'> {
    return {
      plan: { id: plan.id, name: inv.plan_name_snapshot ?? plan.name },
      billing_cycle: inv.billing_cycle,
      period_start: inv.billing_period_start,
      period_end: inv.billing_period_end,
      employee_count: inv.employee_count_snapshot,
      price_per_employee: Number(inv.price_per_employee),
      subtotal: Number(inv.subtotal),
      gst_rate: Number(inv.gst_rate),
      gst_amount: Number(inv.gst_amount),
      total: Number(inv.total),
      proration_amount: 0,
      amount_due_now: Number(inv.total),
      existing_invoice_id: inv.id,
    };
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
    const openLinks =
      await this.paymentRepo.findInitiatedLinksForInvoices(cancelledIds);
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
