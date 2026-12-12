import { Injectable } from '@nestjs/common';
import { PlanRepository } from '../../plan/repositories/plan.repository';
import { OrganizationSubscriptionRepository } from '../../plan/repositories/organization-subscription.repository';
import { EmployeeCountService } from './employee-count.service';
import { GstCalculatorService } from './gst-calculator.service';
import { BillingCycle, Plan } from '../../plan/entities/plan.entity';
import {
  OrganizationSubscription,
  SubscriptionStatus,
} from '../../plan/entities/organization-subscription.entity';

export type PlanCta =
  | 'Current Plan'
  | 'Upgrade Now'
  | 'Downgrade Next Cycle'
  | 'Switch to Annual'
  | 'Switch to Monthly'
  | 'Renew Plan'
  | 'Scheduled'
  | 'Choose Plan';

export interface PlanComparisonRow {
  id: string;
  name: string;
  tier_rank: number;
  description: string | null;
  feature: string[];
  price_per_employee_monthly: number;
  price_per_employee_annual: number;
  annual_discount_percent: number;
  estimated_total_monthly: {
    subtotal: number;
    gst_amount: number;
    total: number;
  };
  estimated_total_annual: {
    subtotal: number;
    gst_amount: number;
    total: number;
  };
  is_current: boolean;
  is_current_cycle: boolean;
  is_pending: boolean;
  cta: PlanCta;
}

@Injectable()
export class PlanComparisonService {
  constructor(
    private readonly planRepo: PlanRepository,
    private readonly subRepo: OrganizationSubscriptionRepository,
    private readonly employeeCount: EmployeeCountService,
    private readonly gst: GstCalculatorService,
  ) {}

  async compare(args: {
    organizationId: string;
    cycle: BillingCycle;
  }): Promise<{ cycle: BillingCycle; plans: PlanComparisonRow[] }> {
    const [plans, latestSub, headcount] = await Promise.all([
      this.planRepo.findAll(),
      this.subRepo.findLatestByOrganization(args.organizationId),
      this.employeeCount.getActiveEmployeeCount(args.organizationId),
    ]);

    const effectiveSub =
      latestSub && latestSub.sub_status !== SubscriptionStatus.CANCELLED
        ? latestSub
        : null;

    const currentPlan = effectiveSub
      ? (plans.find((p) => p.id === effectiveSub.plan_id) ?? null)
      : null;

    const rows = plans.map((p) =>
      this.buildRow(p, args.cycle, effectiveSub, currentPlan, headcount),
    );
    return { cycle: args.cycle, plans: rows };
  }

  private buildRow(
    plan: Plan,
    requestedCycle: BillingCycle,
    currentSub: OrganizationSubscription | null,
    currentPlan: Plan | null,
    headcount: number,
  ): PlanComparisonRow {
    const monthlyUnit = Number(plan.price);
    const annualUnit = Number(plan.price_per_employee_annual);

    const monthlySubtotal = headcount * monthlyUnit;
    const annualSubtotal = headcount * annualUnit;
    const monthly = this.gst.compute(monthlySubtotal);
    const annual = this.gst.compute(annualSubtotal);

    const isCurrent = currentSub?.plan_id === plan.id;
    const isCurrentCycle =
      isCurrent && currentSub?.billing_cycle === requestedCycle;
    const isPending =
      !!currentSub?.pending_plan_id &&
      currentSub.pending_plan_id === plan.id &&
      (currentSub.pending_billing_cycle ?? currentSub.billing_cycle) ===
        requestedCycle;

    return {
      id: plan.id,
      name: plan.name,
      tier_rank: plan.tier_rank,
      description: plan.description,
      feature: plan.feature,
      price_per_employee_monthly: monthlyUnit,
      price_per_employee_annual: annualUnit,
      annual_discount_percent: Number(plan.annual_discount_percent),
      estimated_total_monthly: {
        subtotal: monthly.subtotal,
        gst_amount: monthly.gst_amount,
        total: monthly.total,
      },
      estimated_total_annual: {
        subtotal: annual.subtotal,
        gst_amount: annual.gst_amount,
        total: annual.total,
      },
      is_current: isCurrent,
      is_current_cycle: isCurrentCycle,
      is_pending: isPending,
      cta: pickCta({
        isCurrent,
        isCurrentCycle,
        isPending,
        requestedCycle,
        targetPlan: plan,
        currentPlan,
        currentSub,
      }),
    };
  }
}

function pickCta(args: {
  isCurrent: boolean;
  isCurrentCycle: boolean;
  isPending: boolean;
  requestedCycle: BillingCycle;
  targetPlan: Plan;
  currentPlan: Plan | null;
  currentSub: OrganizationSubscription | null;
}): PlanCta {
  if (!args.currentSub || !args.currentPlan) return 'Choose Plan';
  if (args.isPending) return 'Scheduled';

  const status = args.currentSub.sub_status;
  if (
    status === SubscriptionStatus.EXPIRED ||
    status === SubscriptionStatus.GRACE
  ) {
    if (args.isCurrent && args.isCurrentCycle) return 'Renew Plan';
    return args.targetPlan.tier_rank > args.currentPlan.tier_rank
      ? 'Upgrade Now'
      : 'Choose Plan';
  }

  if (args.currentSub.is_trial) {
    return args.targetPlan.tier_rank > args.currentPlan.tier_rank
      ? 'Upgrade Now'
      : 'Choose Plan';
  }

  if (args.isCurrent && args.isCurrentCycle) return 'Current Plan';

  if (args.isCurrent && !args.isCurrentCycle) {
    return args.requestedCycle === BillingCycle.ANNUAL
      ? 'Switch to Annual'
      : 'Switch to Monthly';
  }

  if (
    args.targetPlan.tier_rank > args.currentPlan.tier_rank ||
    (args.targetPlan.tier_rank === args.currentPlan.tier_rank &&
      Number(args.targetPlan.price) > Number(args.currentPlan.price))
  ) {
    return 'Upgrade Now';
  }

  if (
    args.targetPlan.tier_rank < args.currentPlan.tier_rank ||
    (args.targetPlan.tier_rank === args.currentPlan.tier_rank &&
      Number(args.targetPlan.price) < Number(args.currentPlan.price))
  ) {
    return 'Downgrade Next Cycle';
  }

  return 'Choose Plan';
}
