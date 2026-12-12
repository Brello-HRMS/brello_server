import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import { Organization } from '../../organization/entities/organization.entity';
import { FeedbackTicketRepository } from '../repositories/feedback-ticket.repository';
import { FeedbackCommentRepository } from '../repositories/feedback-comment.repository';
import { FeedbackStatusLogRepository } from '../repositories/feedback-status-log.repository';
import { UpdateTicketDto } from '../dto/update-ticket.dto';
import { PlatformAddCommentDto } from '../dto/platform-add-comment.dto';
import { PlatformQueryFeedbackDto } from '../dto/platform-query-feedback.dto';
import { VALID_TRANSITIONS } from '../enums/feedback-status.enum';
import { NotificationService } from '../../notification/services/notification.service';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';

@Injectable()
export class PlatformFeedbackService {
  constructor(
    private readonly ticketRepo: FeedbackTicketRepository,
    private readonly commentRepo: FeedbackCommentRepository,
    private readonly statusLogRepo: FeedbackStatusLogRepository,
    private readonly notificationService: NotificationService,
    private readonly dataSource: DataSource,
  ) {}

  async findAll(query: PlatformQueryFeedbackDto) {
    const [items, total] = await this.ticketRepo.findAll(query);

    const orgIds = [
      ...new Set(items.map((t) => t.organization_id).filter(Boolean)),
    ];
    let orgNameMap: Record<string, string> = {};
    if (orgIds.length > 0) {
      const orgs = await this.dataSource.getRepository(Organization).find({
        select: ['id', 'name'],
        where: { id: In(orgIds) },
      });
      orgNameMap = Object.fromEntries(orgs.map((o) => [o.id, o.name]));
    }

    return {
      items: items.map((t) => ({
        ...t,
        organization_name: orgNameMap[t.organization_id] ?? null,
      })),
      pagination: { page: query.page ?? 1, limit: query.limit ?? 20, total },
    };
  }

  async findOne(id: string) {
    const ticket = await this.ticketRepo.findById(id);
    if (!ticket) throw new NotFoundException('Feedback ticket not found.');

    const [comments, statusHistory] = await Promise.all([
      this.commentRepo.findByTicket(id, true),
      this.statusLogRepo.findByTicket(id),
    ]);

    return { ...ticket, comments, status_history: statusHistory };
  }

  async update(id: string, adminId: string, dto: UpdateTicketDto) {
    const ticket = await this.ticketRepo.findById(id);
    if (!ticket) throw new NotFoundException('Feedback ticket not found.');

    if (dto.status) {
      const allowed = VALID_TRANSITIONS[ticket.ticket_status];
      if (!allowed.includes(dto.status)) {
        throw new BadRequestException(
          `Cannot transition from "${ticket.ticket_status}" to "${dto.status}".`,
        );
      }
    }

    await this.dataSource.transaction(async (manager) => {
      if (dto.status) {
        const oldStatus = ticket.ticket_status;
        await this.ticketRepo.updateStatus(
          ticket,
          dto.status,
          adminId,
          manager,
        );
        await this.statusLogRepo.log(
          id,
          adminId,
          oldStatus,
          dto.status,
          dto.note ?? undefined,
          manager,
        );
      }
      if (dto.priority) {
        await this.ticketRepo.updatePriority(
          ticket,
          dto.priority,
          adminId,
          manager,
        );
      }
    });

    if (dto.status) {
      this.notifySubmitter(
        ticket.submitted_by,
        ticket.organization_id,
        `Ticket status updated: ${ticket.title}`,
        `Your support ticket "${ticket.title}" has been updated to ${dto.status}.`,
        {
          ticket_id: id,
          new_status: dto.status,
          event_type: NotificationEventType.FEEDBACK_STATUS_UPDATED,
          category: 'Support Ticket',
          details: [
            { label: 'Ticket', value: ticket.title },
            { label: 'New Status', value: String(dto.status) },
          ],
          highlightText: dto.note ? `Note: ${dto.note}` : undefined,
          highlightTone: 'info',
          ctaLabel: 'View Ticket',
          ctaUrl: `${this.notificationService.getFrontendUrl?.() ?? 'http://localhost:5173'}/support/tickets`,
        },
      );
    }

    return ticket;
  }

  async addComment(id: string, adminId: string, dto: PlatformAddCommentDto) {
    const ticket = await this.ticketRepo.findById(id);
    if (!ticket) throw new NotFoundException('Feedback ticket not found.');

    const comment = await this.commentRepo.create({
      ticket_id: id,
      author_id: adminId,
      body: dto.body,
      is_internal: dto.is_internal ?? false,
    });

    if (!dto.is_internal) {
      this.notifySubmitter(
        ticket.submitted_by,
        ticket.organization_id,
        `New reply on your ticket: ${ticket.title}`,
        `The Brello support team replied to your ticket "${ticket.title}".`,
        {
          ticket_id: id,
          event_type: NotificationEventType.FEEDBACK_REPLIED,
          category: 'Support Reply',
          highlightText: dto.body,
          highlightTone: 'info',
          ctaLabel: 'Reply in Brello',
          ctaUrl: `${this.notificationService.getFrontendUrl?.() ?? 'http://localhost:5173'}/support/tickets`,
        },
      );
    }

    return comment;
  }

  async getStats() {
    return this.ticketRepo.getStats();
  }

  private notifySubmitter(
    userId: string,
    organizationId: string | undefined,
    title: string,
    message: string,
    metadata: Record<string, any>,
  ) {
    this.notificationService
      .broadcastAllChannels({
        user_id: userId,
        organization_id: organizationId,
        event_type: metadata.event_type,
        title,
        message,
        metadata,
      })
      .catch(() => {
        // fire-and-forget
      });
  }
}
