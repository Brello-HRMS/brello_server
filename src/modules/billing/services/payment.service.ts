import {
  Injectable,
  BadRequestException,
  NotFoundException,
  Logger,
  ConflictException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InvoiceRepository } from '../repositories/invoice.repository';
import { PaymentRepository } from '../repositories/payment.repository';
import { OrganizationSubscriptionRepository } from '../../plan/repositories/organization-subscription.repository';
import { RazorpayService } from './razorpay.service';
import { InvoiceService } from './invoice.service';
import { BillingNotificationService } from './billing-notification.service';
import { Payment, PaymentStatus } from '../entities/payment.entity';
import { Invoice, InvoiceStatus } from '../entities/invoice.entity';
import { SubscriptionStatus } from '../../plan/entities/organization-subscription.entity';
import { BillingCycle } from '../../plan/entities/plan.entity';
import { Status } from 'src/common/enums';

export interface InitiateResponse {
  payment_id: string;
  razorpay_order_id: string;
  razorpay_key_id: string;
  amount: number;
  currency: string;
  invoice_number: string;
}

export interface VerifyResponse {
  status: PaymentStatus;
  invoice: Invoice;
  next_renewal_date: Date | null;
}

export interface PaymentLinkResponse {
  payment_id: string;
  payment_link_id: string;
  short_url: string;
  amount: number;
  currency: string;
  invoice_number: string;
  status: string;
}

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);

  constructor(
    private readonly paymentRepo: PaymentRepository,
    private readonly invoiceRepo: InvoiceRepository,
    private readonly invoiceService: InvoiceService,
    private readonly subscriptionRepo: OrganizationSubscriptionRepository,
    private readonly razorpay: RazorpayService,
    private readonly billingNotification: BillingNotificationService,
    private readonly config: ConfigService,
  ) {}

  async initiate(args: {
    invoiceId: string;
    organizationId: string;
    enterpriseId: string | null;
  }): Promise<InitiateResponse> {
    const invoice = await this.invoiceRepo.findOneById(
      args.invoiceId,
      args.organizationId,
    );
    if (!invoice) throw new NotFoundException('Invoice not found');
    this.assertPayable(invoice);

    const amountPaise = Math.round(Number(invoice.total) * 100);
    const order = await this.razorpay.createOrder({
      amountInPaise: amountPaise,
      currency: 'INR',
      receipt: invoice.invoice_number,
      notes: {
        invoice_id: invoice.id,
        organization_id: args.organizationId,
      },
    });

    const payment = this.paymentRepo.create({
      invoice_id: invoice.id,
      organization_id: args.organizationId,
      enterprise_id: args.enterpriseId ?? undefined,
      razorpay_order_id: order.id,
      amount: Number(invoice.total),
      currency: order.currency,
      payment_status: PaymentStatus.INITIATED,
      status: Status.ACTIVE,
    });
    const saved = await this.paymentRepo.save(payment);

    return {
      payment_id: saved.id,
      razorpay_order_id: order.id,
      razorpay_key_id: this.razorpay.getKeyId(),
      amount: amountPaise,
      currency: order.currency,
      invoice_number: invoice.invoice_number,
    };
  }

  // Backend-generated hosted payment link. The frontend just opens short_url —
  // no Razorpay Checkout JS needed. Completion arrives via the payment_link.paid
  // webhook.
  async createPaymentLink(args: {
    invoiceId: string;
    organizationId: string;
    enterpriseId: string | null;
  }): Promise<PaymentLinkResponse> {
    const invoice = await this.invoiceRepo.findOneById(
      args.invoiceId,
      args.organizationId,
    );
    if (!invoice) throw new NotFoundException('Invoice not found');
    this.assertPayable(invoice);

    const amountPaise = Math.round(Number(invoice.total) * 100);

    // Persist the payment first so its id can be the link's unique reference_id.
    const payment = this.paymentRepo.create({
      invoice_id: invoice.id,
      organization_id: args.organizationId,
      enterprise_id: args.enterpriseId ?? undefined,
      amount: Number(invoice.total),
      currency: 'INR',
      payment_status: PaymentStatus.INITIATED,
      status: Status.ACTIVE,
    });
    const saved = await this.paymentRepo.save(payment);

    const snapshot = (invoice.billing_profile_snapshot ?? {}) as {
      legal_business_name?: string;
      billing_email?: string;
    };
    const frontendBaseUrl = (
      this.config.get<string>('billing.FRONTEND_URL') || 'http://localhost:5173'
    ).replace(/\/+$/, '');
    const callbackUrl =
      this.config.get<string>('billing.PAYMENT_CALLBACK_URL') ||
      `${frontendBaseUrl}/billing/invoice`;

    try {
      const link = await this.razorpay.createPaymentLink({
        amountInPaise: amountPaise,
        currency: 'INR',
        referenceId: saved.id,
        description: `Invoice ${invoice.invoice_number}`,
        customer: {
          name: snapshot.legal_business_name,
          email: snapshot.billing_email,
        },
        callbackUrl,
        notes: {
          invoice_id: invoice.id,
          organization_id: args.organizationId,
          payment_id: saved.id,
        },
      });

      saved.razorpay_payment_link_id = link.id;
      saved.short_url = link.short_url;
      await this.paymentRepo.save(saved);

      return {
        payment_id: saved.id,
        payment_link_id: link.id,
        short_url: link.short_url,
        amount: amountPaise,
        currency: 'INR',
        invoice_number: invoice.invoice_number,
        status: link.status,
      };
    } catch (err) {
      // Roll the placeholder payment back to FAILED so it isn't left dangling.
      saved.payment_status = PaymentStatus.FAILED;
      saved.failure_reason = 'Payment link creation failed';
      await this.paymentRepo.save(saved);
      throw err;
    }
  }

  async verify(args: {
    organizationId: string;
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
  }): Promise<VerifyResponse> {
    const ok = this.razorpay.verifyCheckoutSignature({
      orderId: args.razorpay_order_id,
      paymentId: args.razorpay_payment_id,
      signature: args.razorpay_signature,
    });
    if (!ok) throw new BadRequestException('Invalid payment signature');

    const payment = await this.paymentRepo.findByRazorpayOrderId(
      args.razorpay_order_id,
    );
    if (!payment) throw new NotFoundException('Payment record not found');
    if (payment.organization_id !== args.organizationId) {
      throw new BadRequestException(
        'Payment does not belong to this organization',
      );
    }

    return this.completeSuccessfulPayment(payment, args.organizationId, {
      razorpay_payment_id: args.razorpay_payment_id,
      razorpay_signature: args.razorpay_signature,
    });
  }

  async verifyPaymentLink(args: {
    organizationId: string;
    razorpay_payment_id: string;
    razorpay_payment_link_id: string;
    razorpay_payment_link_reference_id: string;
    razorpay_payment_link_status: string;
    razorpay_signature: string;
  }): Promise<VerifyResponse> {
    const ok = this.razorpay.verifyPaymentLinkSignature({
      paymentLinkId: args.razorpay_payment_link_id,
      paymentLinkReferenceId: args.razorpay_payment_link_reference_id,
      paymentLinkStatus: args.razorpay_payment_link_status,
      paymentId: args.razorpay_payment_id,
      signature: args.razorpay_signature,
    });
    if (!ok) {
      throw new BadRequestException('Invalid payment link signature');
    }
    if (args.razorpay_payment_link_status !== 'paid') {
      throw new BadRequestException('Payment link is not marked as paid');
    }

    const payment =
      (await this.paymentRepo.findByRazorpayPaymentLinkId(
        args.razorpay_payment_link_id,
      )) ??
      (await this.paymentRepo.findById(
        args.razorpay_payment_link_reference_id,
        args.organizationId,
      ));
    if (!payment) throw new NotFoundException('Payment record not found');
    if (payment.organization_id !== args.organizationId) {
      throw new BadRequestException(
        'Payment does not belong to this organization',
      );
    }

    return this.completeSuccessfulPayment(payment, args.organizationId, {
      razorpay_payment_id: args.razorpay_payment_id,
      razorpay_signature: args.razorpay_signature,
      razorpay_payment_link_id: args.razorpay_payment_link_id,
    });
  }

  private async completeSuccessfulPayment(
    payment: Payment,
    organizationId: string,
    razorpayMeta: {
      razorpay_payment_id: string;
      razorpay_signature: string;
      razorpay_payment_link_id?: string;
    },
  ): Promise<VerifyResponse> {
    // Idempotent: if already Success, return current invoice & renewal state.
    if (payment.payment_status === PaymentStatus.SUCCESS) {
      const invoice = await this.invoiceRepo.findOneById(
        payment.invoice_id,
        organizationId,
      );
      if (!invoice) throw new NotFoundException('Invoice not found');
      return {
        status: PaymentStatus.SUCCESS,
        invoice,
        next_renewal_date: await this.getNextRenewal(invoice.subscription_id),
      };
    }

    const invoice = await this.invoiceRepo.findOneById(
      payment.invoice_id,
      organizationId,
    );
    if (!invoice) throw new NotFoundException('Invoice not found');
    if (invoice.invoice_status === InvoiceStatus.CANCELLED) {
      throw new ConflictException(
        'Cannot complete payment for a cancelled invoice.',
      );
    }

    payment.razorpay_payment_id = razorpayMeta.razorpay_payment_id;
    payment.razorpay_signature = razorpayMeta.razorpay_signature;
    if (razorpayMeta.razorpay_payment_link_id) {
      payment.razorpay_payment_link_id = razorpayMeta.razorpay_payment_link_id;
    }
    payment.payment_status = PaymentStatus.SUCCESS;
    payment.paid_at = new Date();
    await this.paymentRepo.save(payment);

    await this.invoiceService.markPaid(invoice);
    const nextRenewal = await this.renewSubscriptionForInvoice(invoice);
    await this.invoiceRepo.cancelOpenForOrg(organizationId, invoice.id);
    await this.safeNotify(() =>
      this.billingNotification.sendPaymentSuccessReceipt(invoice, nextRenewal),
    );

    return {
      status: PaymentStatus.SUCCESS,
      invoice,
      next_renewal_date: nextRenewal,
    };
  }

  // Webhook handlers — invoked from RazorpayWebhookController after signature
  // verification. Handles both Checkout orders (payment.captured / order.paid)
  // and hosted Payment Links (payment_link.paid).
  async handleWebhookEvent(event: {
    event: string;
    payload: {
      payment?: { entity?: any };
      order?: { entity?: any };
      payment_link?: { entity?: any };
    };
  }): Promise<void> {
    const paymentEntity = event.payload?.payment?.entity;
    const linkEntity = event.payload?.payment_link?.entity;
    const paymentId: string | undefined = paymentEntity?.id;

    // Idempotent: a captured payment id we've already marked succeeded → skip.
    if (paymentId) {
      const existing =
        await this.paymentRepo.findByRazorpayPaymentId(paymentId);
      if (existing?.payment_status === PaymentStatus.SUCCESS) return;
    }

    const payment = await this.resolvePayment(paymentEntity, linkEntity);
    if (!payment) {
      this.logger.warn(
        `Webhook ${event.event} could not be matched to a payment ` +
          `(order=${paymentEntity?.order_id ?? '-'}, link=${linkEntity?.id ?? '-'})`,
      );
      return;
    }

    if (paymentId) payment.razorpay_payment_id = paymentId;
    if (linkEntity?.id) payment.razorpay_payment_link_id = linkEntity.id;
    payment.raw_webhook_payload = event as unknown as Record<string, unknown>;

    const isSuccess =
      event.event === 'payment.captured' ||
      event.event === 'order.paid' ||
      event.event === 'payment_link.paid';

    if (isSuccess) {
      payment.payment_status = PaymentStatus.SUCCESS;
      payment.paid_at = new Date();
      await this.paymentRepo.save(payment);

      const invoice = await this.invoiceRepo.findOneById(
        payment.invoice_id,
        payment.organization_id,
      );
      if (invoice && invoice.invoice_status !== InvoiceStatus.PAID) {
        await this.invoiceService.markPaid(invoice);
        const nextRenewal = await this.renewSubscriptionForInvoice(invoice);
        await this.invoiceRepo.cancelOpenForOrg(
          payment.organization_id,
          invoice.id,
        );
        await this.safeNotify(() =>
          this.billingNotification.sendPaymentSuccessReceipt(
            invoice,
            nextRenewal,
          ),
        );
      }
    } else if (event.event === 'payment.failed') {
      payment.payment_status = PaymentStatus.FAILED;
      payment.failure_reason =
        paymentEntity?.error_description ?? paymentEntity?.error_code ?? null;
      await this.paymentRepo.save(payment);

      const invoice = await this.invoiceRepo.findOneById(
        payment.invoice_id,
        payment.organization_id,
      );
      if (invoice) {
        await this.invoiceService.markFailed(invoice);
        await this.safeNotify(() =>
          this.billingNotification.sendPaymentFailedNotice(
            invoice,
            payment.failure_reason,
          ),
        );
      }
    }
  }

  // Match an incoming webhook to our Payment row — by payment-link id first
  // (link flow), falling back to the order id (Checkout flow).
  private async resolvePayment(
    paymentEntity: any,
    linkEntity: any,
  ): Promise<Payment | null> {
    if (linkEntity?.id) {
      const byLink = await this.paymentRepo.findByRazorpayPaymentLinkId(
        linkEntity.id,
      );
      if (byLink) return byLink;
    }
    if (paymentEntity?.order_id) {
      return this.paymentRepo.findByRazorpayOrderId(paymentEntity.order_id);
    }
    return null;
  }

  private assertPayable(invoice: Invoice): void {
    if (invoice.invoice_status === InvoiceStatus.PAID) {
      throw new ConflictException('Invoice is already paid');
    }
    if (invoice.invoice_status === InvoiceStatus.CANCELLED) {
      throw new BadRequestException('Cancelled invoice cannot be paid');
    }
    if (Number(invoice.total) <= 0) {
      throw new BadRequestException(
        'Zero-amount invoices do not require payment',
      );
    }
  }

  private async renewSubscriptionForInvoice(
    invoice: Invoice,
  ): Promise<Date | null> {
    const sub = await this.subscriptionRepo.findOneById(
      invoice.subscription_id,
    );
    if (!sub) return null;

    const now = new Date();
    // A renewal invoice for a scheduled change (tier and/or cycle) extends
    // from the current end date like a plain renewal does.
    const hasPendingChange =
      !!sub.pending_plan_id || !!sub.pending_billing_cycle;
    const isScheduledDowngrade =
      hasPendingChange &&
      (sub.pending_plan_id ?? sub.plan_id) === invoice.plan_id_snapshot &&
      (sub.pending_billing_cycle ?? sub.billing_cycle) ===
        invoice.billing_cycle;

    const isImmediateSwitchOrReactivation =
      !isScheduledDowngrade &&
      (sub.plan_id !== invoice.plan_id_snapshot ||
        sub.billing_cycle !== invoice.billing_cycle ||
        sub.is_trial ||
        sub.sub_status === SubscriptionStatus.EXPIRED ||
        sub.sub_status === SubscriptionStatus.CANCELLED);

    let nextRenewal: Date;
    if (isImmediateSwitchOrReactivation) {
      sub.plan_id = invoice.plan_id_snapshot;
      sub.billing_cycle = invoice.billing_cycle;
      sub.start_date = now;
      nextRenewal = addCycle(now, invoice.billing_cycle);
    } else {
      const baseDate = sub.end_date && sub.end_date > now ? sub.end_date : now;
      nextRenewal = addCycle(baseDate, invoice.billing_cycle);
      sub.plan_id = invoice.plan_id_snapshot;
      sub.billing_cycle = invoice.billing_cycle;
    }

    sub.sub_status = SubscriptionStatus.ACTIVE;
    sub.is_trial = false;
    sub.grace_period_ends_at = null;
    sub.pending_plan_id = null;
    sub.pending_billing_cycle = null;
    sub.end_date = nextRenewal;
    sub.next_renewal_date = nextRenewal;

    await this.subscriptionRepo.save(sub);
    return nextRenewal;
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

  private async getNextRenewal(subscriptionId: string): Promise<Date | null> {
    const sub = await this.subscriptionRepo.findOneById(subscriptionId);
    return sub?.next_renewal_date ?? null;
  }

  async findByIdForOrg(
    paymentId: string,
    organizationId: string,
  ): Promise<Payment> {
    const payment = await this.paymentRepo.findById(paymentId, organizationId);
    if (!payment) throw new NotFoundException('Payment not found');
    return payment;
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
