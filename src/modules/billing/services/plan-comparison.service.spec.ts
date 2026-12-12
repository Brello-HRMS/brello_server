import { PlanComparisonService } from './plan-comparison.service';
import { BillingOverviewService } from './billing-overview.service';
import { BillingCycle } from '../../plan/entities/plan.entity';
import { SubscriptionStatus } from '../../plan/entities/organization-subscription.entity';
import { InvoiceStatus } from '../entities/invoice.entity';

describe('PlanComparisonService & BillingOverviewService', () => {
  const stdPlan = {
    id: 'plan-std',
    name: 'Standard',
    tier_rank: 1,
    description: 'Standard tier',
    feature: ['Leave'],
    price: 100,
    price_per_employee_annual: 960,
    annual_discount_percent: 20,
  };
  const premPlan = {
    id: 'plan-prem',
    name: 'Premium',
    tier_rank: 2,
    description: 'Premium tier',
    feature: ['Payroll'],
    price: 200,
    price_per_employee_annual: 1920,
    annual_discount_percent: 20,
  };

  let planRepo: any;
  let subRepo: any;
  let employeeCount: any;
  let gst: any;
  let invoiceService: any;
  let comparison: PlanComparisonService;
  let overview: BillingOverviewService;

  beforeEach(() => {
    planRepo = {
      findAll: jest.fn(async () => [stdPlan, premPlan]),
      findOneById: jest.fn(async (id: string) =>
        id === stdPlan.id ? stdPlan : premPlan,
      ),
    };
    subRepo = {
      findLatestByOrganization: jest.fn(),
    };
    employeeCount = {
      getActiveEmployeeCount: jest.fn(async () => 10),
    };
    gst = {
      compute: jest.fn((subtotal: number) => ({
        subtotal,
        gst_rate: 18,
        gst_amount: Math.round(subtotal * 18) / 100,
        total: Math.round(subtotal * 118) / 100,
      })),
    };
    invoiceService = {
      findCurrent: jest.fn(async () => null),
    };

    comparison = new PlanComparisonService(
      planRepo,
      subRepo,
      employeeCount,
      gst,
    );
    overview = new BillingOverviewService(
      subRepo,
      planRepo,
      invoiceService,
      employeeCount,
      gst,
      { get: jest.fn() } as any,
    );
  });

  it('handles CANCELLED subscriptions cleanly in both comparison and overview', async () => {
    subRepo.findLatestByOrganization.mockResolvedValue({
      id: 'sub-1',
      plan_id: stdPlan.id,
      billing_cycle: BillingCycle.MONTHLY,
      sub_status: SubscriptionStatus.CANCELLED,
      is_trial: false,
      start_date: new Date(),
      end_date: new Date(),
      next_renewal_date: null,
    });

    const comp = await comparison.compare({
      organizationId: 'org-1',
      cycle: BillingCycle.MONTHLY,
    });
    expect(comp.plans.every((p) => p.cta === 'Choose Plan')).toBe(true);
    expect(comp.plans.every((p) => !p.is_current)).toBe(true);

    const ov = await overview.build('org-1');
    expect(ov.subscription.sub_status).toBe(SubscriptionStatus.CANCELLED);
    expect(ov.subscription.plan?.name).toBe('Standard');
    expect(ov.subscription.renewal_cta).toBe('Choose Plan');
    expect(ov.pending_change).toBeNull();
  });

  it('marks pending downgrade plan as Scheduled and exposes pending_change', async () => {
    const future = new Date(Date.now() + 2 * 86400_000);
    subRepo.findLatestByOrganization.mockResolvedValue({
      id: 'sub-1',
      plan_id: premPlan.id,
      billing_cycle: BillingCycle.MONTHLY,
      sub_status: SubscriptionStatus.ACTIVE,
      is_trial: false,
      start_date: new Date(),
      end_date: future,
      next_renewal_date: future,
      pending_plan_id: stdPlan.id,
      pending_billing_cycle: BillingCycle.MONTHLY,
    });

    const comp = await comparison.compare({
      organizationId: 'org-1',
      cycle: BillingCycle.MONTHLY,
    });
    const stdRow = comp.plans.find((p) => p.id === stdPlan.id)!;
    const premRow = comp.plans.find((p) => p.id === premPlan.id)!;
    expect(stdRow.is_pending).toBe(true);
    expect(stdRow.cta).toBe('Scheduled');
    expect(premRow.cta).toBe('Current Plan');

    const ov = await overview.build('org-1');
    expect(ov.pending_change?.direction).toBe('tier_downgrade');
    expect(ov.pending_change?.plan?.name).toBe('Standard');
    expect(ov.expiry.is_expiring_soon).toBe(true);
    expect(ov.subscription.renewal_cta).toBe('Renew Subscription');
  });

  it('offers Renew Plan on current plan+cycle when subscription is EXPIRED and exposes pending_invoice', async () => {
    subRepo.findLatestByOrganization.mockResolvedValue({
      id: 'sub-1',
      plan_id: stdPlan.id,
      billing_cycle: BillingCycle.MONTHLY,
      sub_status: SubscriptionStatus.EXPIRED,
      is_trial: false,
      start_date: new Date(),
      end_date: new Date(Date.now() - 86400_000),
      next_renewal_date: null,
    });
    invoiceService.findCurrent.mockResolvedValue({
      id: 'inv-9',
      invoice_number: 'BRL-202611-0009',
      plan_name_snapshot: 'Standard',
      billing_cycle: BillingCycle.MONTHLY,
      total: 1180,
      due_date: new Date(),
      invoice_status: InvoiceStatus.OVERDUE,
      employee_count_snapshot: 10,
      invoice_date: new Date(),
    });

    const comp = await comparison.compare({
      organizationId: 'org-1',
      cycle: BillingCycle.MONTHLY,
    });
    const stdRow = comp.plans.find((p) => p.id === stdPlan.id)!;
    expect(stdRow.cta).toBe('Renew Plan');

    const ov = await overview.build('org-1');
    expect(ov.subscription.renewal_cta).toBe('Pay Invoice');
    expect(ov.pending_invoice?.invoice_number).toBe('BRL-202611-0009');
  });
});
