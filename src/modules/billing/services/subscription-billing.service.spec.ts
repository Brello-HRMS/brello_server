import { BadRequestException, NotFoundException } from '@nestjs/common';
import { SubscriptionBillingService } from './subscription-billing.service';
import { BillingCycle, Plan } from '../../plan/entities/plan.entity';
import {
  OrganizationSubscription,
  SubscriptionStatus,
} from '../../plan/entities/organization-subscription.entity';
import { Invoice, InvoiceStatus } from '../entities/invoice.entity';
import { Status } from 'src/common/enums';

const makePlan = (overrides: Partial<Plan> = {}): Plan =>
  ({
    id: 'plan-std',
    name: 'Standard',
    tier_rank: 1,
    price: 100,
    price_per_employee_annual: 960,
    annual_discount_percent: 20,
    ...overrides,
  }) as Plan;

const makeSub = (
  overrides: Partial<OrganizationSubscription> = {},
): OrganizationSubscription =>
  ({
    id: 'sub-1',
    organization_id: 'org-1',
    enterprise_id: 'ent-1',
    plan_id: 'plan-std',
    billing_cycle: BillingCycle.MONTHLY,
    sub_status: SubscriptionStatus.ACTIVE,
    is_trial: false,
    start_date: new Date('2026-11-01T00:00:00Z'),
    end_date: new Date('2026-12-01T00:00:00Z'),
    next_renewal_date: new Date('2026-12-01T00:00:00Z'),
    pending_plan_id: null,
    pending_billing_cycle: null,
    grace_period_ends_at: null,
    status: Status.ACTIVE,
    plan: makePlan(),
    ...overrides,
  }) as OrganizationSubscription;

describe('SubscriptionBillingService', () => {
  let subOrm: any;
  let subRepo: any;
  let planRepo: any;
  let invoiceRepo: any;
  let paymentRepo: any;
  let razorpay: any;
  let invoiceService: any;
  let billingNotification: any;
  let auditContext: any;
  let service: SubscriptionBillingService;

  const stdPlan = makePlan({
    id: 'plan-std',
    name: 'Standard',
    tier_rank: 1,
    price: 100,
  });
  const premPlan = makePlan({
    id: 'plan-prem',
    name: 'Premium',
    tier_rank: 2,
    price: 200,
  });
  const freePlan = makePlan({
    id: 'plan-free',
    name: 'Free',
    tier_rank: 0,
    price: 0,
    price_per_employee_annual: 0,
  });

  beforeEach(() => {
    subOrm = {
      create: jest.fn((data: any) => ({ id: 'sub-new', ...data })),
      save: jest.fn(async (s: any) => s),
    };
    subRepo = {
      findActiveByOrganization: jest.fn(),
      findLatestByOrganization: jest.fn(),
    };
    planRepo = {
      findOneById: jest.fn(async (id: string) => {
        if (id === stdPlan.id) return stdPlan;
        if (id === premPlan.id) return premPlan;
        if (id === freePlan.id) return freePlan;
        throw new NotFoundException('Plan not found');
      }),
    };
    invoiceRepo = {
      findOpenForOrg: jest.fn(async () => []),
      cancelOpenForOrg: jest.fn(async () => []),
    };
    paymentRepo = {
      findInitiatedLinksForInvoices: jest.fn(async () => []),
    };
    razorpay = {
      cancelPaymentLink: jest.fn(async () => undefined),
    };
    invoiceService = {
      generate: jest.fn(async (input: any) => ({
        id: 'inv-1',
        invoice_number: 'BRL-202611-0001',
        subscription_id: input.subscription.id,
        plan_id_snapshot: input.plan.id,
        plan_name_snapshot: input.plan.name,
        billing_cycle: input.billingCycle,
        total: Number(input.plan.price) * 5 * 1.18,
        invoice_status: InvoiceStatus.PENDING,
      })),
      quote: jest.fn(async (input: any) => {
        const unit =
          input.billingCycle === BillingCycle.ANNUAL
            ? Number(input.plan.price_per_employee_annual)
            : Number(input.plan.price);
        const subtotal = unit * 5;
        return {
          employee_count: 5,
          price_per_employee: unit,
          subtotal,
          gst_rate: 18,
          gst_amount: subtotal * 0.18,
          total: subtotal * 1.18,
        };
      }),
      markPaid: jest.fn(async (inv: Invoice) => {
        inv.invoice_status = InvoiceStatus.PAID;
        return inv;
      }),
    };
    billingNotification = {
      sendInvoiceEmail: jest.fn(async () => ({ sentTo: ['admin@org.com'] })),
      sendSubscriptionCancelledNotice: jest.fn(async () => undefined),
      sendScheduledPlanChangeNotice: jest.fn(async () => undefined),
      sendPendingChangeCancelledNotice: jest.fn(async () => undefined),
    };
    auditContext = { setPreValue: jest.fn() };

    service = new SubscriptionBillingService(
      subOrm,
      subRepo,
      planRepo,
      invoiceRepo,
      paymentRepo,
      razorpay,
      invoiceService,
      billingNotification,
      auditContext,
    );
  });

  describe('upgrade plan', () => {
    it('keeps current subscription active until payment and sends pending invoice email', async () => {
      const current = makeSub();
      subRepo.findLatestByOrganization.mockResolvedValue(current);

      const res = await service.changePlan({
        organizationId: 'org-1',
        enterpriseId: 'ent-1',
        newPlanId: premPlan.id,
        newCycle: BillingCycle.MONTHLY,
      });

      expect(res.applied).toBe('immediate');
      // Must NOT cancel current subscription before payment succeeds
      expect(current.sub_status).toBe(SubscriptionStatus.ACTIVE);
      expect(current.plan_id).toBe(stdPlan.id);
      expect(res.invoice?.plan_id_snapshot).toBe(premPlan.id);
      expect(billingNotification.sendInvoiceEmail).toHaveBeenCalledWith(
        res.invoice,
      );
    });

    it('reuses existing open invoice for the same target plan & cycle', async () => {
      const current = makeSub();
      const existingInv = {
        id: 'inv-open',
        plan_id_snapshot: premPlan.id,
        billing_cycle: BillingCycle.MONTHLY,
        invoice_status: InvoiceStatus.PENDING,
      };
      subRepo.findLatestByOrganization.mockResolvedValue(current);
      invoiceRepo.findOpenForOrg.mockResolvedValue([existingInv]);

      const res = await service.changePlan({
        organizationId: 'org-1',
        enterpriseId: 'ent-1',
        newPlanId: premPlan.id,
        newCycle: BillingCycle.MONTHLY,
      });

      expect(invoiceService.generate).not.toHaveBeenCalled();
      expect(res.invoice?.id).toBe('inv-open');
    });

    it('cancels superseded open invoices and Razorpay payment links when switching to a different plan', async () => {
      const current = makeSub();
      subRepo.findLatestByOrganization.mockResolvedValue(current);
      invoiceRepo.cancelOpenForOrg.mockResolvedValue([{ id: 'inv-old' }]);
      paymentRepo.findInitiatedLinksForInvoices.mockResolvedValue([
        { id: 'pay-1', razorpay_payment_link_id: 'plink_123' },
      ]);

      await service.changePlan({
        organizationId: 'org-1',
        enterpriseId: 'ent-1',
        newPlanId: premPlan.id,
        newCycle: BillingCycle.ANNUAL,
      });

      expect(invoiceRepo.cancelOpenForOrg).toHaveBeenCalledWith('org-1');
      expect(razorpay.cancelPaymentLink).toHaveBeenCalledWith('plink_123');
    });

    it('treats Monthly -> Annual on same plan as immediate upgrade', async () => {
      const current = makeSub({ billing_cycle: BillingCycle.MONTHLY });
      subRepo.findLatestByOrganization.mockResolvedValue(current);

      const res = await service.changePlan({
        organizationId: 'org-1',
        enterpriseId: 'ent-1',
        newPlanId: stdPlan.id,
        newCycle: BillingCycle.ANNUAL,
      });

      expect(res.applied).toBe('immediate');
      expect(invoiceService.generate).toHaveBeenCalled();
    });

    it('rejects changing to the exact same active paid plan and cycle', async () => {
      subRepo.findLatestByOrganization.mockResolvedValue(makeSub());

      await expect(
        service.changePlan({
          organizationId: 'org-1',
          enterpriseId: 'ent-1',
          newPlanId: stdPlan.id,
          newCycle: BillingCycle.MONTHLY,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('auto-settles and activates ₹0 plan changes without requiring Razorpay', async () => {
      const current = makeSub({
        is_trial: true,
        sub_status: SubscriptionStatus.TRIAL,
      });
      subRepo.findLatestByOrganization.mockResolvedValue(current);

      const res = await service.changePlan({
        organizationId: 'org-1',
        enterpriseId: 'ent-1',
        newPlanId: freePlan.id,
        newCycle: BillingCycle.MONTHLY,
      });

      expect(res.applied).toBe('immediate');
      expect(invoiceService.markPaid).toHaveBeenCalled();
      expect(res.subscription.plan_id).toBe(freePlan.id);
      expect(res.subscription.sub_status).toBe(SubscriptionStatus.ACTIVE);
      expect(billingNotification.sendInvoiceEmail).not.toHaveBeenCalled();
    });
  });

  describe('downgrade plan', () => {
    it('defers lower-tier change on active paid subscription to next cycle', async () => {
      const current = makeSub({ plan_id: premPlan.id, plan: premPlan });
      subRepo.findLatestByOrganization.mockResolvedValue(current);

      const res = await service.changePlan({
        organizationId: 'org-1',
        enterpriseId: 'ent-1',
        newPlanId: stdPlan.id,
        newCycle: BillingCycle.MONTHLY,
      });

      expect(res.applied).toBe('next_cycle');
      expect(res.invoice).toBeNull();
      expect(current.pending_plan_id).toBe(stdPlan.id);
      expect(current.pending_billing_cycle).toBe(BillingCycle.MONTHLY);
      expect(
        billingNotification.sendScheduledPlanChangeNotice,
      ).toHaveBeenCalledWith(current, stdPlan.name, BillingCycle.MONTHLY);
    });

    it('rejects duplicate identical scheduled downgrade', async () => {
      const current = makeSub({
        plan_id: premPlan.id,
        pending_plan_id: stdPlan.id,
        pending_billing_cycle: BillingCycle.MONTHLY,
      });
      subRepo.findLatestByOrganization.mockResolvedValue(current);

      await expect(
        service.changePlan({
          organizationId: 'org-1',
          enterpriseId: 'ent-1',
          newPlanId: stdPlan.id,
          newCycle: BillingCycle.MONTHLY,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('applies lower-tier selection immediately when current subscription is EXPIRED or CANCELLED', async () => {
      const expired = makeSub({
        plan_id: premPlan.id,
        sub_status: SubscriptionStatus.EXPIRED,
      });
      subRepo.findLatestByOrganization.mockResolvedValue(expired);

      const res = await service.changePlan({
        organizationId: 'org-1',
        enterpriseId: 'ent-1',
        newPlanId: stdPlan.id,
        newCycle: BillingCycle.MONTHLY,
      });

      expect(res.applied).toBe('immediate');
      expect(res.invoice?.plan_id_snapshot).toBe(stdPlan.id);
    });

    it('allows re-subscribing after CANCELLED subscription', async () => {
      const cancelled = makeSub({
        plan_id: premPlan.id,
        sub_status: SubscriptionStatus.CANCELLED,
      });
      subRepo.findLatestByOrganization.mockResolvedValue(cancelled);

      const res = await service.changePlan({
        organizationId: 'org-1',
        enterpriseId: 'ent-1',
        newPlanId: stdPlan.id,
        newCycle: BillingCycle.MONTHLY,
      });

      expect(res.applied).toBe('immediate');
      expect(subOrm.create).toHaveBeenCalled();
      expect(res.subscription.sub_status).toBe(SubscriptionStatus.EXPIRED); // awaits payment
      expect(res.invoice?.plan_id_snapshot).toBe(stdPlan.id);
    });
  });

  describe('renew', () => {
    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(new Date('2026-11-28T00:00:00Z'));
    });
    afterEach(() => jest.useRealTimers());

    it('issues an invoice for the next period of an expiring active plan', async () => {
      const current = makeSub();
      subRepo.findLatestByOrganization.mockResolvedValue(current);

      const res = await service.renew({
        organizationId: 'org-1',
        enterpriseId: 'ent-1',
      });

      expect(res.reused).toBe(false);
      const input = invoiceService.generate.mock.calls[0][0];
      expect(input.plan.id).toBe(stdPlan.id);
      expect(input.billingCycle).toBe(BillingCycle.MONTHLY);
      // New period starts where the current one ends.
      expect(input.periodStart).toEqual(new Date('2026-12-01T00:00:00Z'));
      expect(input.periodEnd.getTime()).toBeGreaterThan(
        input.periodStart.getTime(),
      );
      // Subscription is untouched until the invoice is paid.
      expect(current.end_date).toEqual(new Date('2026-12-01T00:00:00Z'));
      expect(subOrm.save).not.toHaveBeenCalled();
      expect(billingNotification.sendInvoiceEmail).toHaveBeenCalled();
    });

    it('is idempotent: returns the unpaid renewal invoice instead of a new one', async () => {
      const current = makeSub();
      const open = {
        id: 'inv-renew',
        subscription_id: current.id,
        plan_id_snapshot: stdPlan.id,
        billing_cycle: BillingCycle.MONTHLY,
        billing_period_start: new Date('2026-12-01T00:00:00Z'),
        billing_period_end: new Date('2027-01-01T00:00:00Z'),
        invoice_status: InvoiceStatus.PENDING,
      };
      subRepo.findLatestByOrganization.mockResolvedValue(current);
      invoiceRepo.findOpenForOrg.mockResolvedValue([open]);

      const res = await service.renew({
        organizationId: 'org-1',
        enterpriseId: 'ent-1',
      });

      expect(res.reused).toBe(true);
      expect(res.invoice).toBe(open);
      expect(invoiceService.generate).not.toHaveBeenCalled();
      expect(invoiceRepo.cancelOpenForOrg).not.toHaveBeenCalled();
    });

    it('renews into the scheduled plan and cycle when a change is pending', async () => {
      const current = makeSub({
        plan_id: premPlan.id,
        pending_plan_id: stdPlan.id,
        pending_billing_cycle: BillingCycle.ANNUAL,
      });
      subRepo.findLatestByOrganization.mockResolvedValue(current);

      await service.renew({ organizationId: 'org-1', enterpriseId: 'ent-1' });

      const input = invoiceService.generate.mock.calls[0][0];
      expect(input.plan.id).toBe(stdPlan.id);
      expect(input.billingCycle).toBe(BillingCycle.ANNUAL);
    });

    it('starts the period today for a lapsed (grace) subscription', async () => {
      const current = makeSub({
        sub_status: SubscriptionStatus.GRACE,
        end_date: new Date('2026-11-20T00:00:00Z'),
      });
      subRepo.findLatestByOrganization.mockResolvedValue(current);

      await service.renew({ organizationId: 'org-1', enterpriseId: 'ent-1' });

      const input = invoiceService.generate.mock.calls[0][0];
      expect(input.periodStart).toEqual(new Date('2026-11-28T00:00:00Z'));
    });

    it('extends immediately when the renewal costs nothing', async () => {
      const current = makeSub({ plan_id: freePlan.id });
      subRepo.findLatestByOrganization.mockResolvedValue(current);
      invoiceService.generate.mockImplementationOnce(async (input: any) => ({
        id: 'inv-free',
        subscription_id: input.subscription.id,
        plan_id_snapshot: input.plan.id,
        billing_cycle: input.billingCycle,
        total: 0,
        invoice_status: InvoiceStatus.PENDING,
      }));

      const res = await service.renew({
        organizationId: 'org-1',
        enterpriseId: 'ent-1',
      });

      expect(invoiceService.markPaid).toHaveBeenCalled();
      expect(res.subscription.end_date).toEqual(res.period_end);
      expect(res.subscription.sub_status).toBe(SubscriptionStatus.ACTIVE);
    });

    it('rejects when there is no subscription to renew', async () => {
      subRepo.findLatestByOrganization.mockResolvedValue(
        makeSub({ sub_status: SubscriptionStatus.CANCELLED }),
      );
      await expect(
        service.renew({ organizationId: 'org-1', enterpriseId: 'ent-1' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('previews the renewal amounts without creating anything', async () => {
      subRepo.findLatestByOrganization.mockResolvedValue(makeSub());

      const preview = await service.previewRenewal('org-1');

      expect(preview.kind).toBe('renewal');
      expect(preview.total).toBeCloseTo(590);
      expect(preview.amount_due_now).toBeCloseTo(590);
      expect(preview.period_start).toEqual(new Date('2026-12-01T00:00:00Z'));
      expect(invoiceService.generate).not.toHaveBeenCalled();
    });
  });

  describe('previewChange', () => {
    it('returns exact amounts for an upgrade without creating an invoice', async () => {
      subRepo.findLatestByOrganization.mockResolvedValue(makeSub());

      const preview = await service.previewChange({
        organizationId: 'org-1',
        newPlanId: premPlan.id,
        newCycle: BillingCycle.MONTHLY,
      });

      expect(preview.applied).toBe('immediate');
      expect(preview.employee_count).toBe(5);
      expect(preview.subtotal).toBe(1000);
      expect(preview.gst_amount).toBeCloseTo(180);
      expect(preview.total).toBeCloseTo(1180);
      expect(preview.amount_due_now).toBeCloseTo(1180);
      expect(preview.proration_amount).toBe(0);
      expect(invoiceService.generate).not.toHaveBeenCalled();
      expect(invoiceRepo.cancelOpenForOrg).not.toHaveBeenCalled();
      expect(subOrm.save).not.toHaveBeenCalled();
    });

    it('charges nothing now for a scheduled downgrade', async () => {
      subRepo.findLatestByOrganization.mockResolvedValue(
        makeSub({ plan_id: premPlan.id }),
      );

      const preview = await service.previewChange({
        organizationId: 'org-1',
        newPlanId: stdPlan.id,
        newCycle: BillingCycle.MONTHLY,
      });

      expect(preview.applied).toBe('next_cycle');
      expect(preview.amount_due_now).toBe(0);
      expect(preview.total).toBeCloseTo(590);
      expect(subOrm.save).not.toHaveBeenCalled();
    });

    it('uses the amounts of an open invoice that would be reused', async () => {
      subRepo.findLatestByOrganization.mockResolvedValue(makeSub());
      invoiceRepo.findOpenForOrg.mockResolvedValue([
        {
          id: 'inv-open',
          plan_id_snapshot: premPlan.id,
          plan_name_snapshot: 'Premium',
          billing_cycle: BillingCycle.MONTHLY,
          employee_count_snapshot: 4,
          price_per_employee: '200.00',
          subtotal: '800.00',
          gst_rate: '18.00',
          gst_amount: '144.00',
          total: '944.00',
        },
      ]);

      const preview = await service.previewChange({
        organizationId: 'org-1',
        newPlanId: premPlan.id,
        newCycle: BillingCycle.MONTHLY,
      });

      expect(preview.existing_invoice_id).toBe('inv-open');
      expect(preview.total).toBe(944);
      expect(preview.employee_count).toBe(4);
    });

    it('rejects the same plan and cycle like change-plan does', async () => {
      subRepo.findLatestByOrganization.mockResolvedValue(makeSub());
      await expect(
        service.previewChange({
          organizationId: 'org-1',
          newPlanId: stdPlan.id,
          newCycle: BillingCycle.MONTHLY,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('cancel pending change', () => {
    it('clears pending_plan_id and pending_billing_cycle', async () => {
      const current = makeSub({
        plan_id: premPlan.id,
        pending_plan_id: stdPlan.id,
        pending_billing_cycle: BillingCycle.MONTHLY,
      });
      subRepo.findActiveByOrganization.mockResolvedValue(current);

      const res = await service.cancelPendingChange('org-1');
      expect(res.pending_plan_id).toBeNull();
      expect(res.pending_billing_cycle).toBeNull();
      expect(
        billingNotification.sendPendingChangeCancelledNotice,
      ).toHaveBeenCalledWith(current, premPlan.name, stdPlan.name);
    });
  });
});
