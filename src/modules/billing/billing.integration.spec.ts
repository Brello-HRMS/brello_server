import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import request from 'supertest';

import { SubscriptionController } from './controllers/subscription.controller';
import { InvoiceController } from './controllers/invoice.controller';
import { PaymentController } from './controllers/payment.controller';
import { BillingOverviewController } from './controllers/billing-overview.controller';
import { RazorpayWebhookController } from './controllers/razorpay-webhook.controller';

import { SubscriptionBillingService } from './services/subscription-billing.service';
import { PaymentService } from './services/payment.service';
import { InvoiceService } from './services/invoice.service';
import { InvoicePdfService } from './services/invoice-pdf.service';
import { BillingOverviewService } from './services/billing-overview.service';
import { PlanComparisonService } from './services/plan-comparison.service';
import { GstCalculatorService } from './services/gst-calculator.service';
import { EmployeeCountService } from './services/employee-count.service';
import { BillingProfileService } from './services/billing-profile.service';
import { BillingNotificationService } from './services/billing-notification.service';
import { RazorpayService } from './services/razorpay.service';

import { InvoiceRepository } from './repositories/invoice.repository';
import { PaymentRepository } from './repositories/payment.repository';
import { BillingProfileRepository } from './repositories/billing-profile.repository';
import { OrganizationSubscriptionRepository } from '../plan/repositories/organization-subscription.repository';
import { PlanRepository } from '../plan/repositories/plan.repository';

import {
  OrganizationSubscription,
  SubscriptionStatus,
} from '../plan/entities/organization-subscription.entity';
import { Plan, BillingCycle } from '../plan/entities/plan.entity';
import { Invoice, InvoiceStatus } from './entities/invoice.entity';
import { InvoiceLineItem } from './entities/invoice-line-item.entity';
import { Payment, PaymentStatus } from './entities/payment.entity';
import { BillingProfile } from './entities/billing-profile.entity';
import { UserProfile } from '../user/entities/user-profile.entity';
import { OrganizationProfile } from '../organization/entities/organization-profile.entity';
import { Organization } from '../organization/entities/organization.entity';
import { UserRoleMap } from '../rbac/entities/user-role-map.entity';
import { User } from '../user/entities/user.entity';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AccessGuard } from '../../core/guards/access.guard';
import { AuditContextService } from '../audit/services/audit-context.service';
import { NotificationService } from '../notification/services/notification.service';
import { StorageService } from '../document/services/storage.service';
import { HttpExceptionFilter } from '../../common/filters/http-exception.filter';
import { TransformInterceptor } from '../../common/interceptors/transform.interceptor';
import { Status } from 'src/common/enums';

describe('Billing & Plan Lifecycle (Integration)', () => {
  let app: INestApplication;

  const ORG_ID = '11111111-1111-4111-8111-111111111111';
  const ENT_ID = '22222222-2222-4222-8222-222222222222';
  const USER_ID = '33333333-3333-4333-8333-333333333333';
  const STD_PLAN_ID = '44444444-4444-4444-8444-444444444441';
  const PREM_PLAN_ID = '44444444-4444-4444-8444-444444444442';
  const KEY_SECRET = 'test_key_secret';
  const WEBHOOK_SECRET = 'test_webhook_secret';

  let plans: Plan[];
  let subscriptions: OrganizationSubscription[];
  let invoices: Invoice[];
  let payments: Payment[];
  let sentNotifications: any[];
  let idSeq = 1;
  const nextUuid = () =>
    `99999999-9999-4999-8999-${String(idSeq++).padStart(12, '0')}`;

  beforeEach(async () => {
    idSeq = 1;
    sentNotifications = [];
    plans = [
      {
        id: STD_PLAN_ID,
        name: 'Standard',
        tier_rank: 1,
        description: 'Standard HR',
        feature: ['Attendance', 'Leave'],
        price: 100,
        price_per_employee_annual: 960,
        annual_discount_percent: 20,
        status: Status.ACTIVE,
      } as Plan,
      {
        id: PREM_PLAN_ID,
        name: 'Premium',
        tier_rank: 2,
        description: 'Full Suite',
        feature: ['Attendance', 'Leave', 'Payroll'],
        price: 200,
        price_per_employee_annual: 1920,
        annual_discount_percent: 20,
        status: Status.ACTIVE,
      } as Plan,
    ];

    const futureDate = new Date(Date.now() + 2 * 86400_000);
    subscriptions = [
      {
        id: '55555555-5555-4555-8555-555555555551',
        organization_id: ORG_ID,
        enterprise_id: ENT_ID,
        plan_id: STD_PLAN_ID,
        plan: plans[0],
        billing_cycle: BillingCycle.MONTHLY,
        sub_status: SubscriptionStatus.ACTIVE,
        is_trial: false,
        start_date: new Date(Date.now() - 25 * 86400_000),
        end_date: futureDate,
        next_renewal_date: futureDate,
        pending_plan_id: null,
        pending_billing_cycle: null,
        grace_period_ends_at: null,
        status: Status.ACTIVE,
        created_at: new Date(),
      } as OrganizationSubscription,
    ];
    invoices = [];
    payments = [];

    const mockSubRepo = {
      findLatestByOrganization: jest.fn(async (orgId: string) => {
        const list = subscriptions
          .filter(
            (s) => s.organization_id === orgId && s.status === Status.ACTIVE,
          )
          .sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
        const sub = list[0] ?? null;
        if (sub) sub.plan = plans.find((p) => p.id === sub.plan_id)!;
        return sub;
      }),
      findActiveByOrganization: jest.fn(async (orgId: string) => {
        const list = subscriptions
          .filter(
            (s) =>
              s.organization_id === orgId &&
              s.status === Status.ACTIVE &&
              s.sub_status !== SubscriptionStatus.CANCELLED,
          )
          .sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
        const sub = list[0] ?? null;
        if (sub) sub.plan = plans.find((p) => p.id === sub.plan_id)!;
        return sub;
      }),
      findOneById: jest.fn(async (id: string) => {
        return subscriptions.find((s) => s.id === id) ?? null;
      }),
      save: jest.fn(async (sub: OrganizationSubscription) => {
        const idx = subscriptions.findIndex((s) => s.id === sub.id);
        if (idx >= 0) subscriptions[idx] = sub;
        else subscriptions.push(sub);
        return sub;
      }),
    };

    const mockSubOrm = {
      create: jest.fn((d: any) => ({
        id: nextUuid(),
        created_at: new Date(),
        ...d,
      })),
      save: mockSubRepo.save,
    };

    const mockPlanRepo = {
      findAll: jest.fn(async () => plans),
      findOneById: jest.fn(
        async (id: string) => plans.find((p) => p.id === id)!,
      ),
    };

    const mockInvoiceRepo = {
      create: jest.fn((d: any) => ({
        id: nextUuid(),
        invoice_date: new Date(),
        ...d,
      })),
      save: jest.fn(async (inv: Invoice) => {
        const idx = invoices.findIndex((i) => i.id === inv.id);
        if (idx >= 0) invoices[idx] = inv;
        else invoices.push(inv);
        return inv;
      }),
      findOneById: jest.fn(
        async (id: string, orgId: string) =>
          invoices.find((i) => i.id === id && i.organization_id === orgId) ??
          null,
      ),
      findCurrentForOrg: jest.fn(async (orgId: string) => {
        const open = invoices.filter(
          (i) =>
            i.organization_id === orgId &&
            [
              InvoiceStatus.PENDING,
              InvoiceStatus.FAILED,
              InvoiceStatus.OVERDUE,
            ].includes(i.invoice_status),
        );
        return open[open.length - 1] ?? null;
      }),
      findOpenForOrg: jest.fn(async (orgId: string) =>
        invoices.filter(
          (i) =>
            i.organization_id === orgId &&
            [
              InvoiceStatus.PENDING,
              InvoiceStatus.FAILED,
              InvoiceStatus.OVERDUE,
            ].includes(i.invoice_status),
        ),
      ),
      cancelOpenForOrg: jest.fn(async (orgId: string, excludeId?: string) => {
        const cancelled: Invoice[] = [];
        for (const inv of invoices) {
          if (
            inv.organization_id === orgId &&
            inv.id !== excludeId &&
            [
              InvoiceStatus.PENDING,
              InvoiceStatus.FAILED,
              InvoiceStatus.OVERDUE,
            ].includes(inv.invoice_status)
          ) {
            inv.invoice_status = InvoiceStatus.CANCELLED;
            cancelled.push(inv);
          }
        }
        return cancelled;
      }),
      findAllForOrg: jest.fn(async (orgId: string, opts: any) => {
        const filtered = invoices.filter(
          (i) =>
            i.organization_id === orgId &&
            (!opts.invoice_status || i.invoice_status === opts.invoice_status),
        );
        return { data: filtered, total: filtered.length };
      }),
      nextSequenceForMonth: jest.fn(async () => invoices.length + 1),
    };

    const mockPaymentRepo = {
      create: jest.fn((d: any) => ({ id: nextUuid(), ...d })),
      save: jest.fn(async (p: Payment) => {
        const idx = payments.findIndex((x) => x.id === p.id);
        if (idx >= 0) payments[idx] = p;
        else payments.push(p);
        return p;
      }),
      findById: jest.fn(
        async (id: string, orgId: string) =>
          payments.find((p) => p.id === id && p.organization_id === orgId) ??
          null,
      ),
      findByRazorpayOrderId: jest.fn(
        async (oid: string) =>
          payments.find((p) => p.razorpay_order_id === oid) ?? null,
      ),
      findByRazorpayPaymentId: jest.fn(
        async (pid: string) =>
          payments.find((p) => p.razorpay_payment_id === pid) ?? null,
      ),
      findByRazorpayPaymentLinkId: jest.fn(
        async (lid: string) =>
          payments.find((p) => p.razorpay_payment_link_id === lid) ?? null,
      ),
      findInitiatedLinksForInvoices: jest.fn(async () => []),
    };

    const configMock = {
      get: jest.fn((key: string) => {
        if (key === 'billing.GST_RATE') return 18;
        if (key === 'billing.INVOICE_DUE_DAYS') return 7;
        if (key === 'billing.RAZORPAY_KEY_ID') return 'rzp_test_id';
        if (key === 'billing.RAZORPAY_KEY_SECRET') return KEY_SECRET;
        if (key === 'billing.RAZORPAY_WEBHOOK_SECRET') return WEBHOOK_SECRET;
        if (key === 'billing.FRONTEND_URL') return 'http://localhost:5173';
        return undefined;
      }),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [
        BillingOverviewController,
        SubscriptionController,
        InvoiceController,
        PaymentController,
        RazorpayWebhookController,
      ],
      providers: [
        SubscriptionBillingService,
        PaymentService,
        InvoiceService,
        InvoicePdfService,
        BillingOverviewService,
        PlanComparisonService,
        GstCalculatorService,
        BillingNotificationService,
        RazorpayService,
        { provide: ConfigService, useValue: configMock },
        { provide: OrganizationSubscriptionRepository, useValue: mockSubRepo },
        {
          provide: getRepositoryToken(OrganizationSubscription),
          useValue: mockSubOrm,
        },
        { provide: PlanRepository, useValue: mockPlanRepo },
        { provide: InvoiceRepository, useValue: mockInvoiceRepo },
        { provide: PaymentRepository, useValue: mockPaymentRepo },
        {
          provide: BillingProfileRepository,
          useValue: {
            findByOrg: jest.fn(async () => ({
              organization_id: ORG_ID,
              legal_business_name: 'Acme Pvt Ltd',
              billing_email: 'billing@acme.com',
              country: 'India',
            })),
          },
        },
        {
          provide: BillingProfileService,
          useValue: {
            getOrCreate: jest.fn(async () => ({
              legal_business_name: 'Acme Pvt Ltd',
              gst_number: null,
              billing_address: 'MG Road',
              state: 'KA',
              country: 'India',
              pincode: '560001',
              billing_email: 'billing@acme.com',
            })),
          },
        },
        {
          provide: EmployeeCountService,
          useValue: { getActiveEmployeeCount: jest.fn(async () => 4) },
        },
        {
          provide: getRepositoryToken(InvoiceLineItem),
          useValue: {
            create: jest.fn((d: any) => ({ id: nextUuid(), ...d })),
            save: jest.fn(async (li: any) => li),
          },
        },
        { provide: getRepositoryToken(UserProfile), useValue: {} },
        { provide: getRepositoryToken(OrganizationProfile), useValue: {} },
        {
          provide: getRepositoryToken(Organization),
          useValue: {
            findOne: jest.fn(async () => ({ id: ORG_ID, name: 'Acme Corp' })),
          },
        },
        {
          provide: getRepositoryToken(UserRoleMap),
          useValue: {
            createQueryBuilder: jest.fn(() => ({
              innerJoin: jest.fn().mockReturnThis(),
              select: jest.fn().mockReturnThis(),
              addSelect: jest.fn().mockReturnThis(),
              where: jest.fn().mockReturnThis(),
              andWhere: jest.fn().mockReturnThis(),
              getRawMany: jest.fn(async () => [
                { userId: USER_ID, email: 'admin@acme.com' },
              ]),
            })),
          },
        },
        {
          provide: getRepositoryToken(User),
          useValue: { find: jest.fn(async () => []) },
        },
        {
          provide: NotificationService,
          useValue: {
            send: jest.fn(async (dto: any) => {
              sentNotifications.push(dto);
            }),
          },
        },
        {
          provide: StorageService,
          useValue: {
            uploadFile: jest.fn(async () => undefined),
            generatePresignedDownloadUrl: jest.fn(
              async () => 'https://s3.local/inv.pdf',
            ),
          },
        },
        { provide: AuditContextService, useValue: { setPreValue: jest.fn() } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: any) => {
          const req = ctx.switchToHttp().getRequest();
          const u = {
            userId: USER_ID,
            organizationId: ORG_ID,
            enterpriseId: ENT_ID,
            appId: 'app-admin',
          };
          req.user = u;
          req.loggedInUser = u;
          return true;
        },
      })
      .overrideGuard(AccessGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    await app.init();

    // Stub Razorpay SDK createOrder on the service instance so no external HTTP is made
    const rzpService = app.get(RazorpayService);
    jest.spyOn(rzpService, 'createOrder').mockResolvedValue({
      id: 'order_int_1',
      amount: 94400,
      currency: 'INR',
      status: 'created',
    });
  });

  afterEach(async () => {
    await app.close();
  });

  it('supports upgrade -> pending invoice email -> manual resend -> Razorpay verify -> 1-cycle activation', async () => {
    // 1. Overview shows expiring soon (<= 3 days) without auto_renew
    const ov1 = await request(app.getHttpServer())
      .get('/billing/overview')
      .expect(200);
    expect(ov1.body.data.expiry.is_expiring_soon).toBe(true);
    expect(ov1.body.data.expiry).not.toHaveProperty('auto_renew');

    // 2. Upgrade Standard -> Premium Monthly
    const changeRes = await request(app.getHttpServer())
      .post('/billing/subscriptions/change-plan')
      .send({ plan_id: PREM_PLAN_ID, billing_cycle: BillingCycle.MONTHLY })
      .expect(200);

    expect(changeRes.body.data.applied).toBe('immediate');
    const pendingInvoiceId = changeRes.body.data.invoice.id;
    expect(changeRes.body.data.invoice.invoice_status).toBe(
      InvoiceStatus.PENDING,
    );
    // Current sub remains Standard until paid
    expect(subscriptions[0].plan_id).toBe(STD_PLAN_ID);
    // Pending invoice email was sent automatically
    expect(
      sentNotifications.some((n) => n.metadata?.template === 'billing-invoice'),
    ).toBe(true);

    // 3. Manual Send Invoice endpoint works with optional email
    const sendRes = await request(app.getHttpServer())
      .post(`/billing/invoices/${pendingInvoiceId}/send`)
      .send({ email: 'finance@acme.com' })
      .expect(200);
    expect(sendRes.body.data.sent_to).toEqual(['finance@acme.com']);

    // 4. Initiate & Verify payment with real HMAC signature
    const initRes = await request(app.getHttpServer())
      .post('/billing/payments/initiate')
      .send({ invoice_id: pendingInvoiceId })
      .expect(201);
    const orderId = initRes.body.data.razorpay_order_id;
    const paymentId = 'pay_int_999';
    const sig = crypto
      .createHmac('sha256', KEY_SECRET)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    const verifyRes = await request(app.getHttpServer())
      .post('/billing/payments/verify')
      .send({
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: sig,
      })
      .expect(200);

    expect(verifyRes.body.data.status).toBe(PaymentStatus.SUCCESS);
    expect(subscriptions[0].plan_id).toBe(PREM_PLAN_ID);
    expect(subscriptions[0].sub_status).toBe(SubscriptionStatus.ACTIVE);
    expect(invoices[0].invoice_status).toBe(InvoiceStatus.PAID);
  });

  it('supports downgrade scheduling -> cancellation of pending change -> expired reactivation', async () => {
    // Switch active sub to Premium first
    subscriptions[0].plan_id = PREM_PLAN_ID;

    // 1. Schedule downgrade to Standard
    const downRes = await request(app.getHttpServer())
      .post('/billing/subscriptions/change-plan')
      .send({ plan_id: STD_PLAN_ID, billing_cycle: BillingCycle.MONTHLY })
      .expect(200);
    expect(downRes.body.data.applied).toBe('next_cycle');

    // 2. Plans endpoint marks Standard as Scheduled
    const plansRes = await request(app.getHttpServer())
      .get('/billing/plans?cycle=Monthly')
      .expect(200);
    const stdCard = plansRes.body.data.plans.find(
      (p: any) => p.id === STD_PLAN_ID,
    );
    expect(stdCard.cta).toBe('Scheduled');
    expect(stdCard.is_pending).toBe(true);

    // 3. Cancel pending change
    await request(app.getHttpServer())
      .post('/billing/subscriptions/cancel-pending-change')
      .expect(200);
    expect(subscriptions[0].pending_plan_id).toBeNull();

    // 4. Mark expired and verify organization can renew/choose Standard immediately
    subscriptions[0].sub_status = SubscriptionStatus.EXPIRED;
    const resubRes = await request(app.getHttpServer())
      .post('/billing/subscriptions/change-plan')
      .send({ plan_id: STD_PLAN_ID, billing_cycle: BillingCycle.MONTHLY })
      .expect(200);
    expect(resubRes.body.data.applied).toBe('immediate');
    expect(resubRes.body.data.invoice.plan_id_snapshot).toBe(STD_PLAN_ID);
  });

  it('activates subscription via Razorpay payment_link.paid webhook with valid HMAC signature', async () => {
    const rzpService = app.get(RazorpayService);
    jest.spyOn(rzpService, 'createPaymentLink').mockResolvedValue({
      id: 'plink_int_1',
      short_url: 'https://rzp.io/i/int1',
      status: 'created',
    });

    // Trigger upgrade to create pending invoice
    const changeRes = await request(app.getHttpServer())
      .post('/billing/subscriptions/change-plan')
      .send({ plan_id: PREM_PLAN_ID, billing_cycle: BillingCycle.ANNUAL })
      .expect(200);
    const invId = changeRes.body.data.invoice.id;

    // Create hosted payment link
    await request(app.getHttpServer())
      .post('/billing/payments/link')
      .send({ invoice_id: invId })
      .expect(201);

    // Deliver signed webhook
    const payload = JSON.stringify({
      event: 'payment_link.paid',
      payload: {
        payment: { entity: { id: 'pay_webhook_1' } },
        payment_link: { entity: { id: 'plink_int_1' } },
      },
    });
    const webhookSig = crypto
      .createHmac('sha256', WEBHOOK_SECRET)
      .update(payload)
      .digest('hex');

    await request(app.getHttpServer())
      .post('/billing/webhooks/razorpay')
      .set('x-razorpay-signature', webhookSig)
      .set('Content-Type', 'application/json')
      .send(payload)
      .expect(200);

    expect(subscriptions[0].plan_id).toBe(PREM_PLAN_ID);
    expect(subscriptions[0].billing_cycle).toBe(BillingCycle.ANNUAL);
    expect(invoices[0].invoice_status).toBe(InvoiceStatus.PAID);
  });

  it('creates hosted payment link with callback URL and activates subscription on POST /billing/payments/verify-link', async () => {
    const rzpService = app.get(RazorpayService);
    const createLinkSpy = jest
      .spyOn(rzpService, 'createPaymentLink')
      .mockResolvedValue({
        id: 'plink_cb_1',
        short_url: 'https://rzp.io/i/cb1',
        status: 'created',
      });

    const changeRes = await request(app.getHttpServer())
      .post('/billing/subscriptions/change-plan')
      .send({ plan_id: PREM_PLAN_ID, billing_cycle: BillingCycle.MONTHLY })
      .expect(200);
    const invId = changeRes.body.data.invoice.id;

    const linkRes = await request(app.getHttpServer())
      .post('/billing/payments/link')
      .send({ invoice_id: invId })
      .expect(201);

    expect(linkRes.body.data.short_url).toBe('https://rzp.io/i/cb1');
    expect(createLinkSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        callbackUrl: 'http://localhost:5173/billing/invoice',
      }),
    );

    const paymentRefId = linkRes.body.data.payment_id;
    const rzpPaymentId = 'pay_cb_999';
    const linkId = 'plink_cb_1';
    const linkStatus = 'paid';
    const sig = crypto
      .createHmac('sha256', KEY_SECRET)
      .update(`${linkId}|${paymentRefId}|${linkStatus}|${rzpPaymentId}`)
      .digest('hex');

    const verifyRes = await request(app.getHttpServer())
      .post('/billing/payments/verify-link')
      .send({
        razorpay_payment_id: rzpPaymentId,
        razorpay_payment_link_id: linkId,
        razorpay_payment_link_reference_id: paymentRefId,
        razorpay_payment_link_status: linkStatus,
        razorpay_signature: sig,
      })
      .expect(200);

    expect(verifyRes.body.data.status).toBe(PaymentStatus.SUCCESS);
    expect(subscriptions[0].plan_id).toBe(PREM_PLAN_ID);
    expect(subscriptions[0].sub_status).toBe(SubscriptionStatus.ACTIVE);
    expect(invoices[0].invoice_status).toBe(InvoiceStatus.PAID);
  });
});
