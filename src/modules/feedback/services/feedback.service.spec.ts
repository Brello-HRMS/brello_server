import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { FeedbackService } from './feedback.service';
import { FeedbackType } from '../enums/feedback-type.enum';
import { FeedbackCategory } from '../enums/feedback-category.enum';
import { FeedbackStatus } from '../enums/feedback-status.enum';
import { FeedbackPriority } from '../enums/feedback-priority.enum';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';

describe('FeedbackService', () => {
  let ticketRepo: any;
  let commentRepo: any;
  let notificationService: any;
  let service: FeedbackService;

  beforeEach(() => {
    ticketRepo = {
      create: jest.fn(async (d) => ({ id: 'tkt-1', ...d })),
      findByOrg: jest.fn().mockResolvedValue([[], 0]),
      findByIdAndOrg: jest.fn().mockResolvedValue(null),
    };
    commentRepo = {
      create: jest.fn(async (d) => ({ id: 'cmt-1', ...d })),
      findByTicket: jest.fn().mockResolvedValue([]),
    };
    notificationService = {
      broadcastAllChannels: jest.fn().mockResolvedValue(undefined),
      getFrontendUrl: jest.fn(() => 'https://app.brello.test'),
    };

    service = new FeedbackService(ticketRepo, commentRepo, notificationService);
  });

  describe('create', () => {
    it('throws BadRequestException when FEEDBACK type uses an ISSUE_REPORT category', async () => {
      await expect(
        service.create('u-1', 'ent-1', 'org-1', {
          type: FeedbackType.FEEDBACK,
          category: FeedbackCategory.BUG,
          title: 'Invalid combo',
          ticket_description: 'Details',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(ticketRepo.create).not.toHaveBeenCalled();
    });

    it('throws BadRequestException when ISSUE_REPORT type uses a FEEDBACK category', async () => {
      await expect(
        service.create('u-1', 'ent-1', 'org-1', {
          type: FeedbackType.ISSUE_REPORT,
          category: FeedbackCategory.FEATURE_REQUEST,
          title: 'Invalid combo',
          ticket_description: 'Details',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(ticketRepo.create).not.toHaveBeenCalled();
    });

    it('creates a ticket with SUBMITTED/MEDIUM defaults and notifies submitter', async () => {
      const dto = {
        type: FeedbackType.FEEDBACK,
        category: FeedbackCategory.FEATURE_REQUEST,
        title: 'Dark Mode',
        ticket_description: 'Please add dark theme',
        affected_module: 'settings',
      };

      const res = await service.create('u-1', 'ent-1', 'org-1', dto);

      expect(ticketRepo.create).toHaveBeenCalledWith({
        submitted_by: 'u-1',
        enterprise_id: 'ent-1',
        organization_id: 'org-1',
        type: FeedbackType.FEEDBACK,
        category: FeedbackCategory.FEATURE_REQUEST,
        title: 'Dark Mode',
        ticket_description: 'Please add dark theme',
        affected_module: 'settings',
        attachments: null,
        ticket_status: FeedbackStatus.SUBMITTED,
        priority: FeedbackPriority.MEDIUM,
        created_by: 'u-1',
      });
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          organization_id: 'org-1',
          event_type: NotificationEventType.FEEDBACK_SUBMITTED,
          title: 'Support Ticket Received: Dark Mode',
          metadata: expect.objectContaining({
            ticket_id: 'tkt-1',
            ctaUrl: 'https://app.brello.test/support/tickets',
          }),
        }),
      );
      expect(res.id).toBe('tkt-1');
    });

    it('swallows submitter notification failures without blocking creation', async () => {
      notificationService.broadcastAllChannels.mockRejectedValueOnce(
        new Error('smtp down'),
      );

      const res = await service.create('u-1', 'ent-1', 'org-1', {
        type: FeedbackType.ISSUE_REPORT,
        category: FeedbackCategory.BUG,
        title: 'Crash on save',
        ticket_description: 'Steps to reproduce',
      });
      await new Promise((r) => setImmediate(r));

      expect(res.id).toBe('tkt-1');
    });

    it('also notifies platform admin when PLATFORM_ADMIN_USER_ID env var is configured', async () => {
      const prevUserId = process.env.PLATFORM_ADMIN_USER_ID;
      const prevEmail = process.env.PLATFORM_ADMIN_EMAIL;
      process.env.PLATFORM_ADMIN_USER_ID = 'admin-99';
      process.env.PLATFORM_ADMIN_EMAIL = 'admin@brello.test';

      try {
        let IsolatedFeedbackService: typeof FeedbackService;
        jest.isolateModules(() => {
          ({
            FeedbackService: IsolatedFeedbackService,
          } = require('./feedback.service'));
        });

        const isolatedService = new IsolatedFeedbackService!(
          ticketRepo,
          commentRepo,
          notificationService,
        );

        await isolatedService.create('u-1', 'ent-1', 'org-1', {
          type: FeedbackType.ISSUE_REPORT,
          category: FeedbackCategory.BUG,
          title: 'Login error',
          ticket_description: 'Cannot sign in',
        });

        expect(notificationService.broadcastAllChannels).toHaveBeenCalledTimes(
          2,
        );
        expect(
          notificationService.broadcastAllChannels,
        ).toHaveBeenNthCalledWith(
          2,
          expect.objectContaining({
            user_id: 'admin-99',
            target_email: 'admin@brello.test',
            event_type: NotificationEventType.FEEDBACK_SUBMITTED,
            title: 'New Issue Report submitted',
          }),
        );
      } finally {
        if (prevUserId === undefined) delete process.env.PLATFORM_ADMIN_USER_ID;
        else process.env.PLATFORM_ADMIN_USER_ID = prevUserId;
        if (prevEmail === undefined) delete process.env.PLATFORM_ADMIN_EMAIL;
        else process.env.PLATFORM_ADMIN_EMAIL = prevEmail;
      }
    });
  });

  describe('findAll & findOne', () => {
    it('lists tickets scoped to organization and enterprise with pagination', async () => {
      ticketRepo.findByOrg.mockResolvedValueOnce([[{ id: 'tkt-1' }], 1]);

      const res = await service.findAll('org-1', 'ent-1', {
        page: 2,
        limit: 15,
      });

      expect(ticketRepo.findByOrg).toHaveBeenCalledWith('org-1', 'ent-1', {
        page: 2,
        limit: 15,
      });
      expect(res).toEqual({
        items: [{ id: 'tkt-1' }],
        pagination: { page: 2, limit: 15, total: 1 },
      });
    });

    it('throws NotFoundException when ticket is not found in org', async () => {
      ticketRepo.findByIdAndOrg.mockResolvedValueOnce(null);

      await expect(
        service.findOne('tkt-1', 'org-other'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(commentRepo.findByTicket).not.toHaveBeenCalled();
    });

    it('returns ticket with non-internal comments when found in org', async () => {
      ticketRepo.findByIdAndOrg.mockResolvedValueOnce({
        id: 'tkt-1',
        title: 'Help',
      });
      commentRepo.findByTicket.mockResolvedValueOnce([
        { id: 'cmt-1', body: 'Reply' },
      ]);

      const res = await service.findOne('tkt-1', 'org-1');

      expect(commentRepo.findByTicket).toHaveBeenCalledWith('tkt-1', false);
      expect(res).toEqual({
        id: 'tkt-1',
        title: 'Help',
        comments: [{ id: 'cmt-1', body: 'Reply' }],
      });
    });
  });

  describe('addComment', () => {
    it('throws NotFoundException when ticket does not belong to organization', async () => {
      ticketRepo.findByIdAndOrg.mockResolvedValueOnce(null);

      await expect(
        service.addComment('tkt-1', 'u-1', 'org-other', { body: 'Follow up' }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(commentRepo.create).not.toHaveBeenCalled();
    });

    it('creates a non-internal follow-up comment on the org ticket', async () => {
      ticketRepo.findByIdAndOrg.mockResolvedValueOnce({
        id: 'tkt-1',
        title: 'Bug',
      });

      const res = await service.addComment('tkt-1', 'u-1', 'org-1', {
        body: 'More logs attached',
      });

      expect(commentRepo.create).toHaveBeenCalledWith({
        ticket_id: 'tkt-1',
        author_id: 'u-1',
        body: 'More logs attached',
        is_internal: false,
      });
      expect(res.id).toBe('cmt-1');
    });

    it('blocks non-admin employee from viewing or commenting on another user ticket', async () => {
      ticketRepo.findByIdAndOrg.mockResolvedValue({
        id: 'tkt-2',
        submitted_by: 'u-owner',
      });

      await expect(
        service.findOne('tkt-2', 'org-1', 'u-attacker'),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await expect(
        service.addComment(
          'tkt-2',
          'u-attacker',
          'org-1',
          { body: 'Sneak' },
          true,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });
});
