import { BadRequestException, NotFoundException } from '@nestjs/common';
import { In } from 'typeorm';
import { PlatformFeedbackService } from './platform-feedback.service';
import { FeedbackStatus } from '../enums/feedback-status.enum';
import { FeedbackPriority } from '../enums/feedback-priority.enum';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';
import { Organization } from '../../organization/entities/organization.entity';

describe('PlatformFeedbackService', () => {
  let ticketRepo: any;
  let commentRepo: any;
  let statusLogRepo: any;
  let notificationService: any;
  let orgRepo: any;
  let dataSource: any;
  let service: PlatformFeedbackService;

  beforeEach(() => {
    ticketRepo = {
      findAll: jest.fn().mockResolvedValue([[], 0]),
      findById: jest.fn().mockResolvedValue(null),
      updateStatus: jest.fn(async (ticket, status) => {
        ticket.ticket_status = status;
      }),
      updatePriority: jest.fn(async (ticket, priority) => {
        ticket.priority = priority;
      }),
      getStats: jest.fn().mockResolvedValue({ total: 0 }),
    };
    commentRepo = {
      findByTicket: jest.fn().mockResolvedValue([]),
      create: jest.fn(async (d) => ({ id: 'cmt-1', ...d })),
    };
    statusLogRepo = {
      findByTicket: jest.fn().mockResolvedValue([]),
      log: jest.fn().mockResolvedValue(undefined),
    };
    notificationService = {
      broadcastAllChannels: jest.fn().mockResolvedValue(undefined),
      getFrontendUrl: jest.fn(() => 'https://app.brello.test'),
    };
    orgRepo = {
      find: jest.fn().mockResolvedValue([]),
    };
    dataSource = {
      getRepository: jest.fn(() => orgRepo),
      transaction: jest.fn(async (cb) => cb({})),
    };

    service = new PlatformFeedbackService(
      ticketRepo,
      commentRepo,
      statusLogRepo,
      notificationService,
      dataSource,
    );
  });

  describe('findAll', () => {
    it('enriches tickets with organization_name and returns pagination', async () => {
      ticketRepo.findAll.mockResolvedValueOnce([
        [
          { id: 'tkt-1', organization_id: 'org-1' },
          { id: 'tkt-2', organization_id: 'org-2' },
        ],
        2,
      ]);
      orgRepo.find.mockResolvedValueOnce([{ id: 'org-1', name: 'Acme Corp' }]);

      const res = await service.findAll({ page: 1, limit: 20 });

      expect(dataSource.getRepository).toHaveBeenCalledWith(Organization);
      expect(orgRepo.find).toHaveBeenCalledWith({
        select: ['id', 'name'],
        where: { id: In(['org-1', 'org-2']) },
      });
      expect(res.items).toEqual([
        {
          id: 'tkt-1',
          organization_id: 'org-1',
          organization_name: 'Acme Corp',
        },
        { id: 'tkt-2', organization_id: 'org-2', organization_name: null },
      ]);
      expect(res.pagination).toEqual({ page: 1, limit: 20, total: 2 });
    });

    it('skips Organization query when no tickets have organization_id', async () => {
      ticketRepo.findAll.mockResolvedValueOnce([[], 0]);

      const res = await service.findAll({});

      expect(dataSource.getRepository).not.toHaveBeenCalled();
      expect(res).toEqual({
        items: [],
        pagination: { page: 1, limit: 20, total: 0 },
      });
    });
  });

  describe('findOne', () => {
    it('throws NotFoundException when ticket does not exist', async () => {
      await expect(service.findOne('missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('returns ticket with internal+public comments and status history', async () => {
      ticketRepo.findById.mockResolvedValueOnce({
        id: 'tkt-1',
        title: 'Issue',
      });
      commentRepo.findByTicket.mockResolvedValueOnce([
        { id: 'cmt-1', is_internal: true },
      ]);
      statusLogRepo.findByTicket.mockResolvedValueOnce([
        {
          from_status: FeedbackStatus.SUBMITTED,
          to_status: FeedbackStatus.ACKNOWLEDGED,
        },
      ]);

      const res = await service.findOne('tkt-1');

      expect(commentRepo.findByTicket).toHaveBeenCalledWith('tkt-1', true);
      expect(statusLogRepo.findByTicket).toHaveBeenCalledWith('tkt-1');
      expect(res).toEqual({
        id: 'tkt-1',
        title: 'Issue',
        comments: [{ id: 'cmt-1', is_internal: true }],
        status_history: [
          {
            from_status: FeedbackStatus.SUBMITTED,
            to_status: FeedbackStatus.ACKNOWLEDGED,
          },
        ],
      });
    });
  });

  describe('update', () => {
    it('throws NotFoundException when ticket does not exist', async () => {
      await expect(
        service.update('missing', 'admin-1', {
          status: FeedbackStatus.UNDER_REVIEW,
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws BadRequestException on invalid status transition', async () => {
      ticketRepo.findById.mockResolvedValueOnce({
        id: 'tkt-1',
        ticket_status: FeedbackStatus.SUBMITTED,
      });

      await expect(
        service.update('tkt-1', 'admin-1', { status: FeedbackStatus.RESOLVED }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('updates status and priority in a transaction, logs transition, and notifies submitter', async () => {
      const ticket = {
        id: 'tkt-1',
        title: 'Dark Mode',
        submitted_by: 'u-1',
        organization_id: 'org-1',
        ticket_status: FeedbackStatus.SUBMITTED,
        priority: FeedbackPriority.MEDIUM,
      };
      ticketRepo.findById.mockResolvedValueOnce(ticket);

      const res = await service.update('tkt-1', 'admin-1', {
        status: FeedbackStatus.UNDER_REVIEW,
        priority: FeedbackPriority.HIGH,
        note: 'Queued for Q2',
      });

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(ticketRepo.updateStatus).toHaveBeenCalledWith(
        ticket,
        FeedbackStatus.UNDER_REVIEW,
        'admin-1',
        expect.anything(),
      );
      expect(statusLogRepo.log).toHaveBeenCalledWith(
        'tkt-1',
        'admin-1',
        FeedbackStatus.SUBMITTED,
        FeedbackStatus.UNDER_REVIEW,
        'Queued for Q2',
        expect.anything(),
      );
      expect(ticketRepo.updatePriority).toHaveBeenCalledWith(
        ticket,
        FeedbackPriority.HIGH,
        'admin-1',
        expect.anything(),
      );
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          organization_id: 'org-1',
          event_type: NotificationEventType.FEEDBACK_STATUS_UPDATED,
          metadata: expect.objectContaining({
            ticket_id: 'tkt-1',
            new_status: FeedbackStatus.UNDER_REVIEW,
            highlightText: 'Note: Queued for Q2',
            ctaUrl: 'https://app.brello.test/support/tickets',
          }),
        }),
      );
      expect(res).toBe(ticket);
    });

    it('updates priority alone without logging status change or sending status notification', async () => {
      const ticket = {
        id: 'tkt-1',
        ticket_status: FeedbackStatus.SUBMITTED,
        priority: FeedbackPriority.LOW,
      };
      ticketRepo.findById.mockResolvedValueOnce(ticket);

      await service.update('tkt-1', 'admin-1', {
        priority: FeedbackPriority.CRITICAL,
      });

      expect(ticketRepo.updateStatus).not.toHaveBeenCalled();
      expect(statusLogRepo.log).not.toHaveBeenCalled();
      expect(ticketRepo.updatePriority).toHaveBeenCalledWith(
        ticket,
        FeedbackPriority.CRITICAL,
        'admin-1',
        expect.anything(),
      );
      expect(notificationService.broadcastAllChannels).not.toHaveBeenCalled();
    });
  });

  describe('addComment', () => {
    it('throws NotFoundException when ticket does not exist', async () => {
      await expect(
        service.addComment('missing', 'admin-1', { body: 'Hi' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('creates public reply and notifies submitter', async () => {
      ticketRepo.findById.mockResolvedValueOnce({
        id: 'tkt-1',
        title: 'Export bug',
        submitted_by: 'u-1',
        organization_id: 'org-1',
      });

      const comment = await service.addComment('tkt-1', 'admin-1', {
        body: 'We deployed a fix.',
        is_internal: false,
      });

      expect(commentRepo.create).toHaveBeenCalledWith({
        ticket_id: 'tkt-1',
        author_id: 'admin-1',
        body: 'We deployed a fix.',
        is_internal: false,
      });
      expect(notificationService.broadcastAllChannels).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: 'u-1',
          organization_id: 'org-1',
          event_type: NotificationEventType.FEEDBACK_REPLIED,
          metadata: expect.objectContaining({
            ticket_id: 'tkt-1',
            highlightText: 'We deployed a fix.',
          }),
        }),
      );
      expect(comment.id).toBe('cmt-1');
    });

    it('creates internal note without notifying submitter', async () => {
      ticketRepo.findById.mockResolvedValueOnce({
        id: 'tkt-1',
        title: 'Export bug',
        submitted_by: 'u-1',
        organization_id: 'org-1',
      });

      await service.addComment('tkt-1', 'admin-1', {
        body: 'Investigating DB lock',
        is_internal: true,
      });

      expect(commentRepo.create).toHaveBeenCalledWith({
        ticket_id: 'tkt-1',
        author_id: 'admin-1',
        body: 'Investigating DB lock',
        is_internal: true,
      });
      expect(notificationService.broadcastAllChannels).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('forwards transaction EntityManager to updateStatus and statusLogRepo.log', async () => {
      const txManager = { tag: 'tx-manager' };
      dataSource.transaction.mockImplementationOnce(async (cb: any) =>
        cb(txManager),
      );
      const existing = {
        id: 'tkt-9',
        title: 'CSV export issue',
        ticket_status: FeedbackStatus.SUBMITTED,
        priority: FeedbackPriority.MEDIUM,
        submitted_by: 'u-1',
        organization_id: 'org-1',
      };
      ticketRepo.findById.mockResolvedValueOnce(existing);

      await service.update('tkt-9', 'admin-1', {
        status: FeedbackStatus.UNDER_REVIEW,
        note: 'Assigned to team',
      });

      expect(ticketRepo.updateStatus).toHaveBeenCalledWith(
        existing,
        FeedbackStatus.UNDER_REVIEW,
        'admin-1',
        txManager,
      );
      expect(statusLogRepo.log).toHaveBeenCalledWith(
        'tkt-9',
        'admin-1',
        FeedbackStatus.SUBMITTED,
        FeedbackStatus.UNDER_REVIEW,
        'Assigned to team',
        txManager,
      );
    });
  });

  describe('getStats', () => {
    it('delegates to ticketRepo.getStats', async () => {
      const stats = { total: 5, open: 3 };
      ticketRepo.getStats.mockResolvedValueOnce(stats);

      await expect(service.getStats()).resolves.toEqual(stats);
    });
  });
});
