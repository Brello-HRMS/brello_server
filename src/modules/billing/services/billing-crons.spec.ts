import { SubscriptionExpiryCron } from '../crons/subscription-expiry.cron';
import { TrialReminderCron } from '../crons/trial-reminder.cron';
import { SubscriptionStatus } from '../../plan/entities/organization-subscription.entity';
import { InvoiceStatus } from '../entities/invoice.entity';

describe('Billing Crons', () => {
  describe('SubscriptionExpiryCron', () => {
    it('sends expiry notification once subscription expires (end_date < now), flips expired grace to EXPIRED, and marks overdue invoices', async () => {
      const subJustExpired: any = {
        id: 'sub-g',
        organization_id: 'org-1',
        plan_id: 'plan-std',
        sub_status: SubscriptionStatus.ACTIVE,
      };
      const subGraceEnded: any = {
        id: 'sub-e',
        organization_id: 'org-2',
        plan_id: 'plan-std',
        sub_status: SubscriptionStatus.GRACE,
      };
      const overdueInv: any = {
        id: 'inv-od',
        invoice_number: 'BRL-202611-0005',
        invoice_status: InvoiceStatus.PENDING,
      };

      const subRepo = {
        find: jest
          .fn()
          .mockResolvedValueOnce([subJustExpired])
          .mockResolvedValueOnce([subGraceEnded]),
        save: jest.fn(async (s: any) => s),
      };
      const planRepo = {
        findOne: jest.fn(async () => ({ id: 'plan-std', name: 'Standard' })),
      };
      const invoiceRepo = {
        findPendingPastDue: jest.fn(async () => [overdueInv]),
        save: jest.fn(async (i: any) => i),
      };
      const billingNotification = {
        sendSubscriptionExpiredNotice: jest.fn(async () => undefined),
        sendInvoiceEmail: jest.fn(async () => ({ sentTo: ['a@b.com'] })),
      };
      const config = { get: jest.fn(() => 7) };

      const cron = new SubscriptionExpiryCron(
        subRepo as any,
        planRepo as any,
        invoiceRepo as any,
        billingNotification as any,
        config as any,
      );

      await cron.run();
      expect(subJustExpired.sub_status).toBe(SubscriptionStatus.GRACE);
      expect(
        billingNotification.sendSubscriptionExpiredNotice,
      ).toHaveBeenCalledTimes(1);
      expect(
        billingNotification.sendSubscriptionExpiredNotice,
      ).toHaveBeenCalledWith(subJustExpired, 'Standard');
      expect(subGraceEnded.sub_status).toBe(SubscriptionStatus.EXPIRED);
      expect(overdueInv.invoice_status).toBe(InvoiceStatus.OVERDUE);
      expect(billingNotification.sendInvoiceEmail).toHaveBeenCalledWith(
        overdueInv,
        {
          isReminder: true,
        },
      );
    });
  });

  describe('TrialReminderCron (3-day and 1-day expiry reminders)', () => {
    it('sends expiry emails at 3 days and 1 day before expiry for both TRIAL and ACTIVE plans', async () => {
      const sub3d = {
        id: 'sub-3d',
        organization_id: 'org-1',
        plan_id: 'plan-std',
        sub_status: SubscriptionStatus.TRIAL,
        is_trial: true,
        end_date: new Date(Date.now() + 3 * 86400_000),
      };
      const sub1d = {
        id: 'sub-1d',
        organization_id: 'org-2',
        plan_id: 'plan-prem',
        sub_status: SubscriptionStatus.ACTIVE,
        is_trial: false,
        end_date: new Date(Date.now() + 1 * 86400_000),
      };

      const subRepo = {
        find: jest
          .fn()
          .mockResolvedValueOnce([sub3d]) // offset = 3
          .mockResolvedValueOnce([sub1d]), // offset = 1
      };
      const planRepo = {
        findOne: jest.fn(async ({ where }: any) =>
          where.id === 'plan-prem' ? { name: 'Premium' } : { name: 'Standard' },
        ),
      };
      const billingNotification = {
        sendPlanExpiryReminder: jest.fn(async () => undefined),
      };

      const cron = new TrialReminderCron(
        subRepo as any,
        planRepo as any,
        billingNotification as any,
      );

      await cron.run();
      // Only 2 queries: offsets 3 and 1
      expect(subRepo.find).toHaveBeenCalledTimes(2);
      expect(billingNotification.sendPlanExpiryReminder).toHaveBeenCalledTimes(
        2,
      );
      expect(billingNotification.sendPlanExpiryReminder).toHaveBeenCalledWith(
        sub3d,
        'Standard',
        3,
      );
      expect(billingNotification.sendPlanExpiryReminder).toHaveBeenCalledWith(
        sub1d,
        'Premium',
        1,
      );

      // Second run on same day skips duplicate notifications
      subRepo.find
        .mockResolvedValueOnce([sub3d])
        .mockResolvedValueOnce([sub1d]);
      await cron.run();
      expect(billingNotification.sendPlanExpiryReminder).toHaveBeenCalledTimes(
        2,
      );
    });
  });
});
