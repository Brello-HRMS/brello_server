import { BadRequestException } from '@nestjs/common';
import { BillingNotificationService } from './billing-notification.service';
import { NotificationType } from '../../../common/enums/notification-type.enum';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';
import { BillingCycle } from '../../plan/entities/plan.entity';
import { InvoiceStatus } from '../entities/invoice.entity';

describe('BillingNotificationService', () => {
  let orgRepo: any;
  let userRoleMapRepo: any;
  let userRepo: any;
  let billingProfileService: any;
  let pdfService: any;
  let notificationService: any;
  let service: BillingNotificationService;

  beforeEach(() => {
    orgRepo = {
      findOne: jest.fn(async () => ({ id: 'org-1', name: 'Acme Corp' })),
    };
    const qb = {
      innerJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawMany: jest.fn(async () => [
        { userId: 'u-admin', email: 'admin@acme.com' },
      ]),
    };
    userRoleMapRepo = { createQueryBuilder: jest.fn(() => qb) };
    userRepo = { find: jest.fn(async () => []) };
    billingProfileService = {
      getOrCreate: jest.fn(async () => ({ billing_email: 'billing@acme.com' })),
    };
    pdfService = {
      renderBuffer: jest.fn(async () => Buffer.from('%PDF-1.4 fake')),
    };
    notificationService = { send: jest.fn(async () => undefined) };

    service = new BillingNotificationService(
      orgRepo,
      userRoleMapRepo,
      userRepo,
      billingProfileService,
      pdfService,
      notificationService,
      { get: jest.fn(() => 'http://localhost:5173') } as any,
    );
  });

  it('sends pending invoice email with base64 PDF attachment to billing contact & org admins', async () => {
    const invoice: any = {
      id: 'inv-1',
      organization_id: 'org-1',
      invoice_number: 'BRL-202611-0001',
      plan_name_snapshot: 'Premium',
      billing_cycle: BillingCycle.MONTHLY,
      billing_period_start: new Date('2026-11-01'),
      billing_period_end: new Date('2026-12-01'),
      due_date: new Date('2026-11-08'),
      employee_count_snapshot: 10,
      subtotal: 2000,
      gst_amount: 360,
      total: 2360,
      invoice_status: InvoiceStatus.PENDING,
    };

    const res = await service.sendInvoiceEmail(invoice);

    expect(res.sentTo).toEqual(['billing@acme.com', 'admin@acme.com']);
    const emailCalls = notificationService.send.mock.calls.filter(
      (c: any[]) => c[0].type === NotificationType.EMAIL,
    );
    expect(emailCalls).toHaveLength(2);
    expect(emailCalls[0][0].event_type).toBe(
      NotificationEventType.BILLING_INVOICE_SENT,
    );
    expect(emailCalls[0][0].metadata.organizationName).toBe('Acme Corp');
    expect(emailCalls[0][0].attachments[0].encoding).toBe('base64');
  });

  it('sends to explicit email override when provided', async () => {
    const invoice: any = {
      id: 'inv-1',
      organization_id: 'org-1',
      invoice_number: 'BRL-202611-0001',
      plan_name_snapshot: 'Standard',
      billing_cycle: BillingCycle.MONTHLY,
      billing_period_start: new Date('2026-11-01'),
      billing_period_end: new Date('2026-12-01'),
      due_date: new Date('2026-11-08'),
      employee_count_snapshot: 5,
      subtotal: 500,
      gst_amount: 90,
      total: 590,
      invoice_status: InvoiceStatus.PENDING,
    };

    const res = await service.sendInvoiceEmail(invoice, {
      recipientEmail: 'accounts@acme.com',
      throwOnError: true,
    });

    expect(res.sentTo).toEqual(['accounts@acme.com']);
    expect(notificationService.send).toHaveBeenCalledTimes(1);
  });

  it('throws BadRequestException when throwOnError=true and no recipients exist', async () => {
    billingProfileService.getOrCreate.mockResolvedValue({
      billing_email: null,
    });
    userRoleMapRepo.createQueryBuilder.mockReturnValue({
      innerJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawMany: jest.fn(async () => []),
    });

    await expect(
      service.sendInvoiceEmail(
        {
          id: 'inv-1',
          organization_id: 'org-1',
          invoice_number: 'BRL-1',
        } as any,
        { throwOnError: true },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('sends overdue reminder, payment failed retry link, scheduled plan change, and pending change cancelled emails', async () => {
    const overdueInv: any = {
      id: 'inv-od',
      organization_id: 'org-1',
      invoice_number: 'BRL-202611-0099',
      plan_name_snapshot: 'Premium',
      billing_cycle: BillingCycle.MONTHLY,
      billing_period_start: new Date('2026-11-01'),
      billing_period_end: new Date('2026-12-01'),
      due_date: new Date('2026-11-05'),
      employee_count_snapshot: 5,
      subtotal: 1000,
      gst_amount: 180,
      total: 1180,
      invoice_status: InvoiceStatus.OVERDUE,
    };

    await service.sendInvoiceEmail(overdueInv, { isReminder: true });
    await service.sendPaymentFailedNotice(overdueInv, 'Insufficient funds');
    await service.sendScheduledPlanChangeNotice(
      {
        id: 'sub-1',
        organization_id: 'org-1',
        end_date: new Date('2026-12-01'),
        billing_cycle: BillingCycle.MONTHLY,
      } as any,
      'Standard',
      BillingCycle.MONTHLY,
    );
    await service.sendPendingChangeCancelledNotice(
      {
        id: 'sub-1',
        organization_id: 'org-1',
        billing_cycle: BillingCycle.MONTHLY,
      } as any,
      'Premium',
      'Standard',
    );

    const emailEvents = notificationService.send.mock.calls
      .filter((c: any[]) => c[0].type === NotificationType.EMAIL)
      .map((c: any[]) => c[0]);

    expect(
      emailEvents.some(
        (e: any) =>
          e.event_type === NotificationEventType.BILLING_INVOICE_OVERDUE,
      ),
    ).toBe(true);
    const failedMail = emailEvents.find(
      (e: any) => e.event_type === NotificationEventType.BILLING_PAYMENT_FAILED,
    );
    expect(failedMail.metadata.ctaLabel).toBe('Retry Payment');
    expect(failedMail.metadata.ctaUrl).toContain('/billing/invoice?id=inv-od');
    expect(
      emailEvents.some(
        (e: any) =>
          e.event_type === NotificationEventType.BILLING_PLAN_CHANGE_SCHEDULED,
      ),
    ).toBe(true);
    expect(
      emailEvents.some(
        (e: any) =>
          e.event_type === NotificationEventType.BILLING_PLAN_CHANGE_CANCELLED,
      ),
    ).toBe(true);
  });
});
