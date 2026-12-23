import { BadRequestException, ConflictException } from '@nestjs/common';
import { PaymentService } from './payment.service';
import { PaymentStatus } from '../entities/payment.entity';
import { InvoiceStatus } from '../entities/invoice.entity';
import { SubscriptionStatus } from '../../plan/entities/organization-subscription.entity';
import { BillingCycle } from '../../plan/entities/plan.entity';

describe('PaymentService', () => {
  let paymentRepo: any;
  let invoiceRepo: any;
  let invoiceService: any;
  let subscriptionRepo: any;
  let razorpay: any;
  let billingNotification: any;
  let config: any;
  let service: PaymentService;

  beforeEach(() => {
    paymentRepo = {
      create: jest.fn((d: any) => ({ id: 'pay-1', ...d })),
      save: jest.fn(async (p: any) => p),
      findByRazorpayOrderId: jest.fn(),
      findByRazorpayPaymentId: jest.fn(),
      findByRazorpayPaymentLinkId: jest.fn(),
      findById: jest.fn(),
    };
    invoiceRepo = {
      findOneById: jest.fn(),
      cancelOpenForOrg: jest.fn(async () => []),
    };
    invoiceService = {
      markPaid: jest.fn(async (inv: any) => {
        inv.invoice_status = InvoiceStatus.PAID;
        inv.paid_at = new Date();
        return inv;
      }),
      markFailed: jest.fn(async (inv: any) => {
        inv.invoice_status = InvoiceStatus.FAILED;
        return inv;
      }),
    };
    subscriptionRepo = {
      findOneById: jest.fn(),
      save: jest.fn(async (s: any) => s),
    };
    razorpay = {
      createOrder: jest.fn(async () => ({
        id: 'order_123',
        amount: 59000,
        currency: 'INR',
        status: 'created',
      })),
      createPaymentLink: jest.fn(async () => ({
        id: 'plink_123',
        short_url: 'https://rzp.io/i/mock123',
        status: 'created',
      })),
      getKeyId: jest.fn(() => 'rzp_test_key'),
      verifyCheckoutSignature: jest.fn(() => true),
      verifyPaymentLinkSignature: jest.fn(() => true),
    };
    billingNotification = {
      sendPaymentSuccessReceipt: jest.fn(async () => undefined),
      sendPaymentFailedNotice: jest.fn(async () => undefined),
    };
    config = { get: jest.fn() };

    service = new PaymentService(
      paymentRepo,
      invoiceRepo,
      invoiceService,
      subscriptionRepo,
      razorpay,
      billingNotification,
      config,
    );
  });

  it('rejects initiating payment for PAID, CANCELLED, or ₹0 invoices', async () => {
    invoiceRepo.findOneById.mockResolvedValue({
      id: 'inv-1',
      invoice_status: InvoiceStatus.PAID,
      total: 100,
    });
    await expect(
      service.initiate({
        invoiceId: 'inv-1',
        organizationId: 'org-1',
        enterpriseId: null,
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    invoiceRepo.findOneById.mockResolvedValue({
      id: 'inv-1',
      invoice_status: InvoiceStatus.CANCELLED,
      total: 100,
    });
    await expect(
      service.initiate({
        invoiceId: 'inv-1',
        organizationId: 'org-1',
        enterpriseId: null,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    invoiceRepo.findOneById.mockResolvedValue({
      id: 'inv-1',
      invoice_status: InvoiceStatus.PENDING,
      total: 0,
    });
    await expect(
      service.initiate({
        invoiceId: 'inv-1',
        organizationId: 'org-1',
        enterpriseId: null,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('activates upgraded plan for exactly 1 cycle (no 2x period extension) on verify', async () => {
    const now = Date.now();
    const oldEnd = new Date(now + 20 * 86400_000);
    const sub = {
      id: 'sub-1',
      organization_id: 'org-1',
      plan_id: 'plan-std',
      billing_cycle: BillingCycle.MONTHLY,
      sub_status: SubscriptionStatus.ACTIVE,
      is_trial: false,
      start_date: new Date(now - 10 * 86400_000),
      end_date: oldEnd,
      next_renewal_date: oldEnd,
      pending_plan_id: null,
      pending_billing_cycle: null,
    };
    const invoice = {
      id: 'inv-1',
      invoice_number: 'BRL-202611-0001',
      subscription_id: 'sub-1',
      organization_id: 'org-1',
      plan_id_snapshot: 'plan-prem',
      plan_name_snapshot: 'Premium',
      billing_cycle: BillingCycle.MONTHLY,
      total: 1180,
      invoice_status: InvoiceStatus.PENDING,
    };
    paymentRepo.findByRazorpayOrderId.mockResolvedValue({
      id: 'pay-1',
      invoice_id: 'inv-1',
      organization_id: 'org-1',
      razorpay_order_id: 'order_123',
      payment_status: PaymentStatus.INITIATED,
    });
    invoiceRepo.findOneById.mockResolvedValue(invoice);
    subscriptionRepo.findOneById.mockResolvedValue(sub);

    const res = await service.verify({
      organizationId: 'org-1',
      razorpay_order_id: 'order_123',
      razorpay_payment_id: 'pay_rzp_1',
      razorpay_signature: 'sig_ok',
    });

    expect(res.status).toBe(PaymentStatus.SUCCESS);
    expect(sub.plan_id).toBe('plan-prem');
    expect(sub.sub_status).toBe(SubscriptionStatus.ACTIVE);
    // Roughly 1 month from now (28..31 days), NOT ~50 days!
    const diffDays = (sub.end_date.getTime() - now) / 86400_000;
    expect(diffDays).toBeGreaterThanOrEqual(27);
    expect(diffDays).toBeLessThanOrEqual(32);
    expect(invoiceRepo.cancelOpenForOrg).toHaveBeenCalledWith('org-1', 'inv-1');
    expect(billingNotification.sendPaymentSuccessReceipt).toHaveBeenCalled();
  });

  it('applies scheduled downgrade from sub.end_date on renewal invoice payment', async () => {
    const futureEnd = new Date(Date.now() + 5 * 86400_000);
    const sub = {
      id: 'sub-1',
      plan_id: 'plan-prem',
      billing_cycle: BillingCycle.MONTHLY,
      sub_status: SubscriptionStatus.ACTIVE,
      is_trial: false,
      end_date: futureEnd,
      next_renewal_date: futureEnd,
      pending_plan_id: 'plan-std',
      pending_billing_cycle: BillingCycle.MONTHLY,
    };
    const invoice = {
      id: 'inv-ren',
      subscription_id: 'sub-1',
      organization_id: 'org-1',
      plan_id_snapshot: 'plan-std',
      plan_name_snapshot: 'Standard',
      billing_cycle: BillingCycle.MONTHLY,
      total: 590,
      invoice_status: InvoiceStatus.PENDING,
    };
    paymentRepo.findByRazorpayOrderId.mockResolvedValue({
      id: 'pay-2',
      invoice_id: 'inv-ren',
      organization_id: 'org-1',
      payment_status: PaymentStatus.INITIATED,
    });
    invoiceRepo.findOneById.mockResolvedValue(invoice);
    subscriptionRepo.findOneById.mockResolvedValue(sub);

    await service.verify({
      organizationId: 'org-1',
      razorpay_order_id: 'order_ren',
      razorpay_payment_id: 'pay_rzp_2',
      razorpay_signature: 'sig_ok',
    });

    expect(sub.plan_id).toBe('plan-std');
    expect(sub.pending_plan_id).toBeNull();
    expect(sub.end_date.getTime()).toBeGreaterThan(
      futureEnd.getTime() + 25 * 86400_000,
    );
  });

  it.each([
    [
      'plain renewal of the same plan',
      null,
      null,
      'plan-std',
      BillingCycle.MONTHLY,
    ],
    [
      'scheduled cycle-only change',
      null,
      BillingCycle.MONTHLY,
      'plan-std',
      BillingCycle.MONTHLY,
    ],
  ])(
    'extends from sub.end_date on paying a renewal invoice (%s)',
    async (_label, pendingPlan, pendingCycle, invPlan, invCycle) => {
      const futureEnd = new Date(Date.now() + 2 * 86400_000);
      const originalStart = new Date(Date.now() - 28 * 86400_000);
      const sub = {
        id: 'sub-1',
        plan_id: 'plan-std',
        billing_cycle: pendingCycle
          ? BillingCycle.ANNUAL
          : BillingCycle.MONTHLY,
        sub_status: SubscriptionStatus.ACTIVE,
        is_trial: false,
        start_date: originalStart,
        end_date: futureEnd,
        next_renewal_date: futureEnd,
        pending_plan_id: pendingPlan,
        pending_billing_cycle: pendingCycle,
      };
      const invoice = {
        id: 'inv-ren',
        subscription_id: 'sub-1',
        organization_id: 'org-1',
        plan_id_snapshot: invPlan,
        plan_name_snapshot: 'Standard',
        billing_cycle: invCycle,
        total: 590,
        invoice_status: InvoiceStatus.PENDING,
      };
      paymentRepo.findByRazorpayOrderId.mockResolvedValue({
        id: 'pay-3',
        invoice_id: 'inv-ren',
        organization_id: 'org-1',
        payment_status: PaymentStatus.INITIATED,
      });
      invoiceRepo.findOneById.mockResolvedValue(invoice);
      subscriptionRepo.findOneById.mockResolvedValue(sub);

      await service.verify({
        organizationId: 'org-1',
        razorpay_order_id: 'order_ren',
        razorpay_payment_id: 'pay_rzp_3',
        razorpay_signature: 'sig_ok',
      });

      // Remaining days are kept: the new period runs from the old end date.
      expect(sub.end_date.getTime()).toBeGreaterThan(
        futureEnd.getTime() + 27 * 86400_000,
      );
      expect(sub.start_date).toBe(originalStart);
      expect(sub.billing_cycle).toBe(invCycle);
      expect(sub.pending_billing_cycle).toBeNull();
    },
  );

  it('handles payment_link.paid webhook idempotently', async () => {
    const sub = {
      id: 'sub-1',
      plan_id: 'plan-std',
      billing_cycle: BillingCycle.MONTHLY,
      sub_status: SubscriptionStatus.EXPIRED,
      is_trial: false,
      end_date: new Date(Date.now() - 86400_000),
      next_renewal_date: null,
    };
    const invoice = {
      id: 'inv-1',
      subscription_id: 'sub-1',
      organization_id: 'org-1',
      plan_id_snapshot: 'plan-std',
      plan_name_snapshot: 'Standard',
      billing_cycle: BillingCycle.MONTHLY,
      total: 590,
      invoice_status: InvoiceStatus.OVERDUE,
    };
    paymentRepo.findByRazorpayPaymentId.mockResolvedValue(null);
    paymentRepo.findByRazorpayPaymentLinkId.mockResolvedValue({
      id: 'pay-link-1',
      invoice_id: 'inv-1',
      organization_id: 'org-1',
      payment_status: PaymentStatus.INITIATED,
    });
    invoiceRepo.findOneById.mockResolvedValue(invoice);
    subscriptionRepo.findOneById.mockResolvedValue(sub);

    await service.handleWebhookEvent({
      event: 'payment_link.paid',
      payload: {
        payment: { entity: { id: 'pay_rzp_link' } },
        payment_link: { entity: { id: 'plink_1' } },
      },
    });

    expect(invoice.invoice_status).toBe(InvoiceStatus.PAID);
    expect(sub.sub_status).toBe(SubscriptionStatus.ACTIVE);
    expect(billingNotification.sendPaymentSuccessReceipt).toHaveBeenCalled();
  });

  it('creates payment link with FRONTEND_URL/billing/invoice callback fallback and verifies link callback idempotently', async () => {
    config.get.mockImplementation((key: string) =>
      key === 'billing.FRONTEND_URL' ? 'http://localhost:5173/' : undefined,
    );
    const sub = {
      id: 'sub-1',
      plan_id: 'plan-std',
      billing_cycle: BillingCycle.MONTHLY,
      sub_status: SubscriptionStatus.ACTIVE,
      is_trial: false,
      end_date: new Date(Date.now() + 86400_000),
      next_renewal_date: null,
    };
    const invoice = {
      id: 'inv-link-1',
      invoice_number: 'BRL-202611-0099',
      subscription_id: 'sub-1',
      organization_id: 'org-1',
      plan_id_snapshot: 'plan-prem',
      plan_name_snapshot: 'Premium',
      billing_cycle: BillingCycle.ANNUAL,
      total: 11328,
      invoice_status: InvoiceStatus.PENDING,
      billing_profile_snapshot: {
        legal_business_name: 'Acme Pvt Ltd',
        billing_email: 'billing@acme.com',
      },
    };
    invoiceRepo.findOneById.mockResolvedValue(invoice);
    subscriptionRepo.findOneById.mockResolvedValue(sub);

    const linkRes = await service.createPaymentLink({
      invoiceId: 'inv-link-1',
      organizationId: 'org-1',
      enterpriseId: null,
    });

    expect(linkRes.short_url).toBe('https://rzp.io/i/mock123');
    expect(razorpay.createPaymentLink).toHaveBeenCalledWith(
      expect.objectContaining({
        callbackUrl: 'http://localhost:5173/billing/invoice',
        referenceId: 'pay-1',
      }),
    );

    const paymentRow = {
      id: 'pay-1',
      invoice_id: 'inv-link-1',
      organization_id: 'org-1',
      razorpay_payment_link_id: 'plink_123',
      payment_status: PaymentStatus.INITIATED,
    };
    paymentRepo.findByRazorpayPaymentLinkId.mockResolvedValue(paymentRow);

    const verified = await service.verifyPaymentLink({
      organizationId: 'org-1',
      razorpay_payment_id: 'pay_rzp_99',
      razorpay_payment_link_id: 'plink_123',
      razorpay_payment_link_reference_id: 'pay-1',
      razorpay_payment_link_status: 'paid',
      razorpay_signature: 'sig_link_ok',
    });

    expect(verified.status).toBe(PaymentStatus.SUCCESS);
    expect(invoice.invoice_status).toBe(InvoiceStatus.PAID);
    expect(sub.plan_id).toBe('plan-prem');
    expect(sub.billing_cycle).toBe(BillingCycle.ANNUAL);
    expect(billingNotification.sendPaymentSuccessReceipt).toHaveBeenCalledTimes(
      1,
    );

    // Calling verifyPaymentLink again (e.g. after webhook) is idempotent
    const verifiedAgain = await service.verifyPaymentLink({
      organizationId: 'org-1',
      razorpay_payment_id: 'pay_rzp_99',
      razorpay_payment_link_id: 'plink_123',
      razorpay_payment_link_reference_id: 'pay-1',
      razorpay_payment_link_status: 'paid',
      razorpay_signature: 'sig_link_ok',
    });
    expect(verifiedAgain.status).toBe(PaymentStatus.SUCCESS);
    expect(billingNotification.sendPaymentSuccessReceipt).toHaveBeenCalledTimes(
      1,
    );

    razorpay.verifyPaymentLinkSignature.mockReturnValueOnce(false);
    await expect(
      service.verifyPaymentLink({
        organizationId: 'org-1',
        razorpay_payment_id: 'pay_rzp_99',
        razorpay_payment_link_id: 'plink_123',
        razorpay_payment_link_reference_id: 'pay-1',
        razorpay_payment_link_status: 'paid',
        razorpay_signature: 'bad_sig',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('marks invoice FAILED and sends retry email when payment.failed webhook arrives', async () => {
    const invoice = {
      id: 'inv-fail',
      invoice_number: 'BRL-202611-0100',
      organization_id: 'org-1',
      plan_name_snapshot: 'Premium',
      billing_cycle: BillingCycle.MONTHLY,
      total: 1180,
      invoice_status: InvoiceStatus.PENDING,
    };
    paymentRepo.findByRazorpayPaymentId.mockResolvedValue(null);
    paymentRepo.findByRazorpayOrderId.mockResolvedValue({
      id: 'pay-fail-1',
      invoice_id: 'inv-fail',
      organization_id: 'org-1',
      payment_status: PaymentStatus.INITIATED,
    });
    invoiceRepo.findOneById.mockResolvedValue(invoice);

    await service.handleWebhookEvent({
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: 'pay_rzp_fail',
            order_id: 'order_fail_1',
            error_description: 'Card declined',
          },
        },
      },
    });

    expect(invoice.invoice_status).toBe(InvoiceStatus.FAILED);
    expect(billingNotification.sendPaymentFailedNotice).toHaveBeenCalledWith(
      invoice,
      'Card declined',
    );
  });
});
