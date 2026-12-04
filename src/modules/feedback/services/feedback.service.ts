import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { FeedbackTicketRepository } from '../repositories/feedback-ticket.repository';
import { FeedbackCommentRepository } from '../repositories/feedback-comment.repository';
import { CreateFeedbackTicketDto } from '../dto/create-feedback-ticket.dto';
import { AddCommentDto } from '../dto/add-comment.dto';
import { OrgQueryFeedbackDto } from '../dto/org-query-feedback.dto';
import { FeedbackStatus } from '../enums/feedback-status.enum';
import { FeedbackPriority } from '../enums/feedback-priority.enum';
import { FeedbackType } from '../enums/feedback-type.enum';
import {
  FEEDBACK_CATEGORIES,
  ISSUE_CATEGORIES,
} from '../enums/feedback-category.enum';
import { NotificationService } from '../../notification/services/notification.service';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';

// Platform admin user ID / email to notify — resolved via env/config in production
const PLATFORM_ADMIN_NOTIFICATION_USER_ID =
  process.env.PLATFORM_ADMIN_USER_ID ?? null;
const PLATFORM_ADMIN_NOTIFICATION_EMAIL =
  process.env.PLATFORM_ADMIN_EMAIL ?? null;

@Injectable()
export class FeedbackService {
  constructor(
    private readonly ticketRepo: FeedbackTicketRepository,
    private readonly commentRepo: FeedbackCommentRepository,
    private readonly notificationService: NotificationService,
  ) {}

  async create(
    userId: string,
    enterpriseId: string,
    organizationId: string,
    dto: CreateFeedbackTicketDto,
  ) {
    this.validateTypeCategory(dto.type, dto.category);

    const ticket = await this.ticketRepo.create({
      submitted_by: userId,
      enterprise_id: enterpriseId,
      organization_id: organizationId,
      type: dto.type,
      category: dto.category,
      title: dto.title,
      ticket_description: dto.ticket_description,
      affected_module: dto.affected_module ?? null,
      attachments: dto.attachments ?? null,
      ticket_status: FeedbackStatus.SUBMITTED,
      priority: FeedbackPriority.MEDIUM,
      created_by: userId,
    });

    void this.notificationService
      .broadcastAllChannels({
        user_id: userId,
        organization_id: organizationId,
        event_type: NotificationEventType.FEEDBACK_SUBMITTED,
        title: `Support Ticket Received: ${dto.title}`,
        message:
          'Thank you for reaching out! We have received your ticket and our support team will review it shortly.',
        metadata: {
          ticket_id: ticket.id,
          category: 'Support Ticket',
          details: [
            { label: 'Ticket Title', value: dto.title },
            { label: 'Type', value: String(dto.type) },
            { label: 'Category', value: String(dto.category) },
            { label: 'Status', value: FeedbackStatus.SUBMITTED },
          ],
          ctaLabel: 'View Ticket',
          ctaUrl: `${this.notificationService.getFrontendUrl?.() ?? 'http://localhost:5173'}/support/tickets`,
        },
      })
      .catch(() => {});

    this.notifyPlatformAdmin(
      `New ${dto.type === FeedbackType.FEEDBACK ? 'Feedback' : 'Issue Report'} submitted`,
      `"${dto.title}" submitted by an org user.`,
      {
        ticket_id: ticket.id,
        event_type: NotificationEventType.FEEDBACK_SUBMITTED,
        category: 'Support Ticket',
        details: [
          { label: 'Title', value: dto.title },
          { label: 'Category', value: String(dto.category) },
        ],
      },
    );

    return ticket;
  }

  async findAll(
    organizationId: string,
    enterpriseId: string,
    query: OrgQueryFeedbackDto,
    submittedBy?: string,
  ) {
    const [items, total] = submittedBy
      ? await this.ticketRepo.findByOrg(
          organizationId,
          enterpriseId,
          query,
          submittedBy,
        )
      : await this.ticketRepo.findByOrg(organizationId, enterpriseId, query);
    return {
      items,
      pagination: { page: query.page ?? 1, limit: query.limit ?? 20, total },
    };
  }

  async findOne(id: string, organizationId: string, submittedBy?: string) {
    const ticket = await this.ticketRepo.findByIdAndOrg(id, organizationId);
    if (!ticket) throw new NotFoundException('Feedback ticket not found.');
    if (submittedBy && ticket.submitted_by !== submittedBy) {
      throw new ForbiddenException(
        'You can only view your own feedback tickets.',
      );
    }

    const comments = await this.commentRepo.findByTicket(id, false);
    return { ...ticket, comments };
  }

  async addComment(
    ticketId: string,
    userId: string,
    organizationId: string,
    dto: AddCommentDto,
    restrictToSubmitter = false,
  ) {
    const ticket = await this.ticketRepo.findByIdAndOrg(
      ticketId,
      organizationId,
    );
    if (!ticket) throw new NotFoundException('Feedback ticket not found.');
    if (restrictToSubmitter && ticket.submitted_by !== userId) {
      throw new ForbiddenException(
        'You can only comment on your own feedback tickets.',
      );
    }

    const comment = await this.commentRepo.create({
      ticket_id: ticketId,
      author_id: userId,
      body: dto.body,
      is_internal: false,
    });

    this.notifyPlatformAdmin(
      'New follow-up comment',
      `A follow-up was added to ticket "${ticket.title}".`,
      {
        ticket_id: ticketId,
        event_type: NotificationEventType.FEEDBACK_REPLIED,
        category: 'Support Ticket',
        highlightText: dto.body,
        highlightTone: 'info',
      },
    );

    return comment;
  }

  private validateTypeCategory(type: FeedbackType, category: any) {
    if (
      type === FeedbackType.FEEDBACK &&
      !FEEDBACK_CATEGORIES.includes(category)
    ) {
      throw new BadRequestException(
        `Category "${category}" is not valid for type FEEDBACK. Use FEATURE_REQUEST, SUGGESTION, or PRAISE.`,
      );
    }
    if (
      type === FeedbackType.ISSUE_REPORT &&
      !ISSUE_CATEGORIES.includes(category)
    ) {
      throw new BadRequestException(
        `Category "${category}" is not valid for type ISSUE_REPORT. Use BUG, UI_UX, PERFORMANCE, or DATA_ISSUE.`,
      );
    }
  }

  private notifyPlatformAdmin(
    title: string,
    message: string,
    metadata: Record<string, any>,
  ) {
    if (
      !PLATFORM_ADMIN_NOTIFICATION_USER_ID &&
      !PLATFORM_ADMIN_NOTIFICATION_EMAIL
    )
      return;
    this.notificationService
      .broadcastAllChannels({
        user_id: PLATFORM_ADMIN_NOTIFICATION_USER_ID ?? undefined,
        target_email: PLATFORM_ADMIN_NOTIFICATION_EMAIL ?? undefined,
        event_type: metadata.event_type,
        title,
        message,
        metadata,
      })
      .catch(() => {
        // fire-and-forget — notification failure must not block the response
      });
  }
}
