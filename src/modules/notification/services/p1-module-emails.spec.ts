jest.mock('uuid', () => ({ v4: () => 'uuid-p1-1' }));

import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';
import { NotificationType } from '../../../common/enums/notification-type.enum';
import { PayrollReminderCron } from '../../payroll/services/payroll-reminder.cron';
import { PayrollAutoRunCron } from '../../payroll/services/payroll-auto-run.cron';
import { EmployeeSalaryEngine } from '../../payroll/services/employee-salary.service';
import { PayrollProcessingService } from '../../payroll/services/payroll-processing.service';
import {
  PayrollItemStatus,
  PayrollRunStatus,
} from '../../payroll/enums/payroll.enum';
import { IssuedLetterService } from '../../letter-management/issued-letters/services/issued-letter.service';
import { IssuedLetterDeliveryStatus } from '../../letter-management/issued-letters/enums/issued-letter-delivery-status.enum';
import { OfferApprovalService } from '../../offer-management/services/offer-approval.service';
import { OfferNotificationService } from '../../offer-management/services/offer-notification.service';
import { OfferSchedulerService } from '../../offer-management/services/offer-scheduler.service';
import { OfferStatus } from '../../offer-management/enums/offer-status.enum';
import { FeedbackService } from '../../feedback/services/feedback.service';
import { PlatformFeedbackService } from '../../feedback/services/platform-feedback.service';
import { FeedbackType } from '../../feedback/enums/feedback-type.enum';
import { FeedbackCategory } from '../../feedback/enums/feedback-category.enum';
import { FeedbackStatus } from '../../feedback/enums/feedback-status.enum';

function makeMockNotificationService() {
  return {
    send: jest.fn(async () => undefined),
    broadcastAllChannels: jest.fn(async () => undefined),
    notifyOrgAdmins: jest.fn(async () => undefined),
    notifyManagerAndOrgAdmins: jest.fn(async () => undefined),
    getFrontendUrl: jest.fn(() => 'http://localhost:5173'),
  };
}

describe('P1 Module Emails (Payroll, Letter Management, Offer Management, Feedback)', () => {
  describe('Payroll notifications & emails', () => {
    it('PayrollReminderCron notifies org admins when attendance, corrections, or leaves are pending', async () => {
      const notificationService = makeMockNotificationService();
      const todayDay = new Date().getUTCDate();
      const payoutDay = todayDay + 4 <= 28 ? todayDay + 4 : 28;
      // Compute setting payout_date so (payout_date - 4) === todayDay unless clamped
      const setting = {
        organization_id: 'org-1',
        payout_date: todayDay <= 24 ? todayDay + 4 : 28,
      };
      if (todayDay > 24 && todayDay !== 28) {
        // Test the exact trigger logic with a fixed Date spy
        jest.useFakeTimers().setSystemTime(new Date('2026-12-24T00:00:00Z'));
        setting.payout_date = 28;
      }

      const cron = new PayrollReminderCron(
        { find: jest.fn(async () => [setting]) } as any,
        { count: jest.fn(async () => 2) } as any,
        {
          findEmployeesWithPendingAttendance: jest.fn(async () => [
            { id: 'a1' },
          ]),
          findEmployeesWithPendingCorrections: jest.fn(async () => [
            { id: 'c1' },
          ]),
        } as any,
        notificationService as any,
      );

      await cron.handleCron();
      jest.useRealTimers();

      expect(notificationService.notifyOrgAdmins).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: 'org-1',
          event_type: NotificationEventType.PAYROLL_REMINDER,
        }),
      );
      void payoutDay;
    });

    it('PayrollAutoRunCron notifies org admins on draft run creation and on failure', async () => {
      const notificationService = makeMockNotificationService();
      const runRepo = {
        findByPeriod: jest.fn(async () => null),
        create: jest
          .fn()
          .mockResolvedValueOnce({ id: 'run-1' })
          .mockRejectedValueOnce(new Error('DB write error')),
      };
      const cron = new PayrollAutoRunCron(
        {
          find: jest.fn(async () => [
            { organization_id: 'org-1', enterprise_id: 'ent-1' },
            { organization_id: 'org-2', enterprise_id: 'ent-1' },
          ]),
        } as any,
        runRepo as any,
        notificationService as any,
      );

      await cron.run();
      expect(notificationService.notifyOrgAdmins).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: 'org-1',
          event_type: NotificationEventType.PAYROLL_AUTO_RUN,
        }),
      );
      expect(notificationService.notifyOrgAdmins).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: 'org-2',
          event_type: NotificationEventType.PAYROLL_AUTO_RUN,
        }),
      );
    });

    it('PayrollProcessingService.lock attaches payslip PDF URL and EmployeeSalaryEngine notifies salary assignment', async () => {
      const notificationService = makeMockNotificationService();
      const run: any = {
        id: 'run-1',
        organization_id: 'org-1',
        month: 'nov',
        year: 2026,
        run_status: PayrollRunStatus.COMPLETED,
      };
      const proc = new PayrollProcessingService(
        { save: jest.fn(async (r: any) => r) } as any,
        {
          countByStatus: jest.fn(async () => ({
            [PayrollItemStatus.PENDING]: 0,
            [PayrollItemStatus.ERROR]: 0,
          })),
          findAllByRun: jest.fn(async () => [
            {
              id: 'item-1',
              user_id: 'u-1',
              item_status: PayrollItemStatus.PROCESSED,
              net: 55000,
            },
          ]),
        } as any,
        {} as any,
        { markPaidForRun: jest.fn(async () => undefined) } as any,
        {} as any,
        {} as any,
        { getRun: jest.fn(async () => run) } as any,
        {
          generateForRun: jest.fn(async () => undefined),
          getDownloadUrl: jest.fn(async () => ({
            url: 'https://s3.local/payslip.pdf',
          })),
        } as any,
        { setPreValue: jest.fn() } as any,
        notificationService as any,
      );

      await proc.lock(
        { userId: 'admin-1', organizationId: 'org-1' } as any,
        'run-1',
      );
      await new Promise((r) => setTimeout(r, 0));
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          organization_id: 'org-1',
          event_type: NotificationEventType.PAYROLL_LOCKED,
          attachments: [
            {
              filename: 'Payslip_NOV_2026.pdf',
              url: 'https://s3.local/payslip.pdf',
            },
          ],
        }),
      );

      const salaryEngine = new EmployeeSalaryEngine(
        {
          findActiveSalary: jest.fn(async () => ({
            id: 'sal-1',
            ctc: 1200000,
          })),
          findSalaryWithComponents: jest.fn(async () => ({
            id: 'sal-1',
            ctc: 1200000,
            components: [],
          })),
          createNewVersion: jest.fn(async (d: any) => ({ id: 'sal-2', ...d })),
        } as any,
        { getTemplateById: jest.fn(async () => ({ components: [] })) } as any,
        { setPreValue: jest.fn() } as any,
        notificationService as any,
      );

      await salaryEngine.updateEmployeeSalaryStructure(
        'ent-1',
        'org-1',
        'u-1',
        {
          effective_from: '2026-12-01',
          components: [],
        } as any,
      );
      await new Promise((r) => setTimeout(r, 0));
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          event_type: NotificationEventType.PAYROLL_SALARY_REVISED,
        }),
      );
    });
  });

  describe('Letter Management emails', () => {
    it('emails employee with PDF attachment on letter generation and emails issuer on acknowledgment', async () => {
      const notificationService = makeMockNotificationService();
      const letterEntity: any = {
        id: 'let-1',
        organization_id: 'org-1',
        employee_id: 'u-1',
        generated_by: 'hr-1',
        title: 'Appraisal Letter',
        letter_number: 'LTR-2026-0001',
        pdf_document_id: 'doc-1',
        delivery_status: IssuedLetterDeliveryStatus.ISSUED,
      };
      const service = new IssuedLetterService(
        { transaction: jest.fn(async (fn: any) => fn({})) } as any,
        {
          findById: jest.fn(async () => letterEntity),
          findByIdForEmployee: jest.fn(async () => letterEntity),
          markViewed: jest.fn(async () => undefined),
          acknowledge: jest.fn(async () => undefined),
          findByIdempotencyKey: jest.fn(async () => null),
          createWithManager: jest.fn(async () => letterEntity),
        } as any,
        {
          findPublishedByOrg: jest.fn(async () => ({
            id: 'tpl-1',
            version: 1,
            name: 'Appraisal Letter',
            category_id: 'cat-1',
            signatory_id: null,
            include_salary_table: false,
          })),
        } as any,
        {
          resolve: jest.fn(async () => ({ values: {}, missing: [] })),
          getSalaryTable: jest.fn(async () => null),
          getSignatory: jest.fn(async () => null),
        } as any,
        {
          build: jest.fn(() => ({
            heading: '',
            paragraphs: [],
            bulletList: [],
            salaryTable: null,
            signatory: null,
          })),
        } as any,
        { build: jest.fn(async () => Buffer.from('%PDF')) } as any,
        { reserveNumber: jest.fn(async () => 'LTR-2026-0001') } as any,
        {
          uploadDocument: jest.fn(async () => ({ id: 'doc-1' })),
          getSignedUrl: jest.fn(async () => ({
            url: 'https://s3.local/letter.pdf',
          })),
        } as any,
        notificationService as any,
        {} as any,
        { log: jest.fn(async () => undefined) } as any,
      );

      await service.generate(
        {
          userId: 'hr-1',
          organizationId: 'org-1',
          enterpriseId: 'ent-1',
        } as any,
        { employee_id: 'u-1', template_id: 'tpl-1', custom_values: {} } as any,
      );
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          event_type: NotificationEventType.LETTER_ISSUED,
          attachments: [
            {
              filename: 'LTR-2026-0001.pdf',
              url: 'https://s3.local/letter.pdf',
            },
          ],
        }),
      );

      letterEntity.delivery_status = IssuedLetterDeliveryStatus.VIEWED;
      await service.acknowledgeMine(
        {
          userId: 'u-1',
          organizationId: 'org-1',
          enterpriseId: 'ent-1',
        } as any,
        'let-1',
      );
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'hr-1',
          event_type: NotificationEventType.LETTER_ACKNOWLEDGED,
        }),
      );
    });
  });

  describe('Offer Management emails', () => {
    it('sends offer revision, approver, approval-completed, and expired emails', async () => {
      const notificationService = makeMockNotificationService();
      const offerNotif = new OfferNotificationService(
        notificationService as any,
      );

      // Revised offer email uses OFFER_UPDATED
      await offerNotif.sendOfferEmail({
        candidate: {
          first_name: 'Sam',
          last_name: 'Lee',
          email: 'sam@example.com',
        } as any,
        offer: {
          id: 'off-1',
          organization_id: 'org-1',
          offer_number: 'OFF-2026-0001',
          position: 'Senior Engineer',
          current_version: 2,
        } as any,
        portalLink: 'https://brello.co.in/offer/tok',
        isRevision: true,
        changeSummary: 'Updated base salary',
      });
      expect(notificationService.send).toHaveBeenCalledWith(
        expect.objectContaining({
          target_email: 'sam@example.com',
          type: NotificationType.EMAIL,
          event_type: NotificationEventType.OFFER_UPDATED,
        }),
      );

      // Approval service notifies approver and HR on completion
      const approvalService = new OfferApprovalService(
        {
          find: jest.fn(async () => [
            {
              id: 'st-1',
              step_order: 1,
              approver_id: 'app-1',
              role_name: 'VP Eng',
            },
          ]),
          update: jest.fn(async () => undefined),
        } as any,
        {
          findOneByOrg: jest.fn(async () => ({
            id: 'off-1',
            offer_number: 'OFF-2026-0001',
            offer_status: OfferStatus.PENDING_APPROVAL,
            current_approval_step: 1,
            modified_by: 'hr-1',
          })),
          update: jest.fn(async () => undefined),
        } as any,
        { record: jest.fn(async () => undefined) } as any,
        offerNotif,
      );

      await approvalService.approve(
        {
          userId: 'app-1',
          organizationId: 'org-1',
          enterpriseId: 'ent-1',
        } as any,
        'off-1',
        { comment: 'LGTM' },
      );
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'hr-1',
          event_type: NotificationEventType.OFFER_APPROVAL_COMPLETED,
        }),
      );

      // Offer scheduler expiry notifies HR & candidate
      const scheduler = new OfferSchedulerService(
        {
          findExpired: jest.fn(async () => [
            {
              id: 'off-exp',
              organization_id: 'org-1',
              enterprise_id: 'ent-1',
              candidate_id: 'cand-1',
              offer_number: 'OFF-2026-0009',
              position: 'Designer',
              modified_by: 'hr-1',
            },
          ]),
          update: jest.fn(async () => undefined),
        } as any,
        {} as any,
        { record: jest.fn(async () => undefined) } as any,
        {
          findOneByOrg: jest.fn(async () => ({
            first_name: 'Alex',
            last_name: 'Kim',
            email: 'alex@example.com',
          })),
        } as any,
        {} as any,
        offerNotif,
      );
      await scheduler.expireStaleOffers();
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'hr-1',
          event_type: NotificationEventType.OFFER_EXPIRED,
        }),
      );
      expect(notificationService.send).toHaveBeenCalledWith(
        expect.objectContaining({
          target_email: 'alex@example.com',
          type: NotificationType.EMAIL,
          event_type: NotificationEventType.OFFER_EXPIRED,
        }),
      );
    });
  });

  describe('Feedback (Support Tickets) emails', () => {
    it('emails submitter on creation confirmation, status changes, and public replies', async () => {
      const notificationService = makeMockNotificationService();
      const ticket = {
        id: 'tkt-1',
        submitted_by: 'u-1',
        organization_id: 'org-1',
        title: 'Payroll CSV export broken',
        ticket_status: FeedbackStatus.SUBMITTED,
      };
      const feedbackService = new FeedbackService(
        { create: jest.fn(async () => ticket) } as any,
        {} as any,
        notificationService as any,
      );

      await feedbackService.create('u-1', 'ent-1', 'org-1', {
        type: FeedbackType.ISSUE_REPORT,
        category: FeedbackCategory.BUG,
        title: 'Payroll CSV export broken',
        ticket_description: 'Returns 500 error',
      } as any);
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          event_type: NotificationEventType.FEEDBACK_SUBMITTED,
        }),
      );

      const platformFeedback = new PlatformFeedbackService(
        {
          findById: jest.fn(async () => ticket),
          updateStatus: jest.fn(async () => undefined),
          updatePriority: jest.fn(async () => undefined),
        } as any,
        { create: jest.fn(async () => ({ id: 'cmt-1' })) } as any,
        { log: jest.fn(async () => undefined) } as any,
        notificationService as any,
        { transaction: jest.fn(async (fn: any) => fn({})) } as any,
      );

      await platformFeedback.update('tkt-1', 'plat-1', {
        status: FeedbackStatus.ACKNOWLEDGED,
        note: 'Investigating now',
      } as any);
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          event_type: NotificationEventType.FEEDBACK_STATUS_UPDATED,
        }),
      );

      await platformFeedback.addComment('tkt-1', 'plat-1', {
        body: 'Fix deployed to staging.',
        is_internal: false,
      });
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          event_type: NotificationEventType.FEEDBACK_REPLIED,
        }),
      );
    });
  });
});
