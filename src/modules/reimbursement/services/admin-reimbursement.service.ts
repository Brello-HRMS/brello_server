import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ReimbursementRepository } from '../repositories/reimbursement.repository';
import { AdminReimbursementQueryDto } from '../dto/admin-query.dto';
import { UpdateStatusDto } from '../dto/update-status.dto';
import { ReimbursementStatus } from '../enums/reimbursement.enum';
import { User } from '../../user/entities/user.entity';
import { NotificationService } from '../../notification/services/notification.service';
import { NotificationEventType } from '../../../common/enums/notification-event-type.enum';

/** How long the reviewer has to undo an approve/reject. */
export const REIMBURSEMENT_UNDO_WINDOW_MS = 2 * 60 * 1000;

@Injectable()
export class AdminReimbursementService {
  constructor(
    private readonly reimbursementRepository: ReimbursementRepository,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly notificationService: NotificationService,
  ) {}

  async findAll(
    enterpriseId: string,
    orgId: string,
    query: AdminReimbursementQueryDto,
  ) {
    const [items, total] = await this.reimbursementRepository.findAll(
      enterpriseId,
      orgId,
      query,
    );

    const employeeIds = [...new Set(items.map((r) => r.employee_id))];

    const users = employeeIds.length
      ? await this.userRepo
          .createQueryBuilder('u')
          .leftJoinAndSelect('u.user_profile', 'p')
          .whereInIds(employeeIds)
          .getMany()
      : [];

    const userMap = new Map(users.map((u) => [u.id, u]));

    const enriched = items.map((r) => {
      const user = userMap.get(r.employee_id);
      return {
        ...r,
        employee: user
          ? {
              id: user.id,
              name: `${user.first_name} ${user.last_name}`.trim(),
              employee_code: user.user_profile?.employee_id ?? null,
            }
          : null,
      };
    });

    return {
      items: enriched,
      pagination: {
        page: query.page ?? 1,
        limit: query.limit ?? 20,
        total,
      },
    };
  }

  async updateStatus(
    id: string,
    dto: UpdateStatusDto,
    adminId: string,
    organizationId?: string,
  ) {
    const reimbursement = await this.reimbursementRepository.findById(id);
    if (
      !reimbursement ||
      (organizationId && reimbursement.organization_id !== organizationId)
    ) {
      throw new NotFoundException('Reimbursement not found.');
    }

    if (reimbursement.reimb_status !== ReimbursementStatus.PENDING) {
      throw new ConflictException(
        'Only pending reimbursements can be approved or rejected.',
      );
    }
    if (
      dto.status === ReimbursementStatus.APPROVED &&
      reimbursement.employee_id === adminId
    ) {
      throw new ForbiddenException(
        'Employees cannot approve their own reimbursement requests.',
      );
    }

    if (
      dto.status !== ReimbursementStatus.APPROVED &&
      dto.status !== ReimbursementStatus.REJECTED
    ) {
      throw new BadRequestException('Status must be APPROVED or REJECTED.');
    }

    const trimmedReason = dto.rejection_reason?.trim();
    if (dto.status === ReimbursementStatus.REJECTED && !trimmedReason) {
      throw new BadRequestException(
        'Rejection reason is required when rejecting.',
      );
    }

    const updated = await this.reimbursementRepository.updateStatus(
      reimbursement,
      dto.status,
      trimmedReason,
      adminId,
    );

    const isApproved = dto.status === ReimbursementStatus.APPROVED;
    const amountLabel = `₹${Number(reimbursement.amount).toFixed(2)}`;
    const title = isApproved
      ? 'Reimbursement Approved'
      : 'Reimbursement Rejected';
    const body = isApproved
      ? `Your reimbursement claim "${reimbursement.title}" (${amountLabel}) has been approved for payout.`
      : `Your reimbursement claim "${reimbursement.title}" (${amountLabel}) has been rejected.`;

    await this.notificationService
      .broadcastAllChannels({
        user_id: reimbursement.employee_id,
        organization_id: reimbursement.organization_id,
        title,
        message: body,
        event_type: isApproved
          ? NotificationEventType.REIMBURSEMENT_APPROVED
          : NotificationEventType.REIMBURSEMENT_REJECTED,
        metadata: {
          category: 'Reimbursement',
          details: [
            { label: 'Claim', value: reimbursement.title },
            { label: 'Amount', value: amountLabel },
            { label: 'Status', value: isApproved ? 'Approved' : 'Rejected' },
          ],
          highlightText:
            !isApproved && dto.rejection_reason
              ? `Rejection reason: ${dto.rejection_reason}`
              : undefined,
          highlightTone: isApproved ? 'success' : 'danger',
          ctaLabel: 'View My Reimbursements',
          ctaUrl: `${this.notificationService.getFrontendUrl()}/reimbursement/me`,
        },
      })
      .catch((err) => console.error(err));

    return updated;
  }

  /**
   * Undo an approve/reject: back to Pending. Only the reviewer who decided,
   * only within {@link REIMBURSEMENT_UNDO_WINDOW_MS}, and only while nothing
   * downstream happened (not paid, not picked up by payroll).
   */
  async revertToPending(id: string, adminId: string, organizationId?: string) {
    const reimbursement = await this.reimbursementRepository.findById(id);
    if (
      !reimbursement ||
      (organizationId && reimbursement.organization_id !== organizationId)
    ) {
      throw new NotFoundException('Reimbursement not found.');
    }
    if (reimbursement.reimb_status === ReimbursementStatus.PENDING) {
      throw new ConflictException('This claim is already pending.');
    }
    if (reimbursement.is_paid || reimbursement.processed_in_payroll_id) {
      throw new ConflictException(
        'This claim has already been paid, so the decision cannot be undone.',
      );
    }
    if (!reimbursement.reviewed_by || reimbursement.reviewed_by !== adminId) {
      throw new ForbiddenException(
        'Only the person who made this decision can undo it.',
      );
    }
    const decidedAfter = new Date(Date.now() - REIMBURSEMENT_UNDO_WINDOW_MS);
    if (
      !reimbursement.reviewed_at ||
      new Date(reimbursement.reviewed_at) < decidedAfter
    ) {
      throw new ConflictException(
        'The undo window has passed. Ask the employee to raise a new claim if needed.',
      );
    }

    const reverted = await this.reimbursementRepository.revertToPending(
      reimbursement,
      adminId,
      decidedAfter,
    );
    if (!reverted) {
      throw new ConflictException(
        'This claim changed in the meantime, so the decision cannot be undone.',
      );
    }
    return reverted;
  }

  async markPaid(id: string, adminId: string, organizationId?: string) {
    const reimbursement = await this.reimbursementRepository.findById(id);
    if (
      !reimbursement ||
      (organizationId && reimbursement.organization_id !== organizationId)
    ) {
      throw new NotFoundException('Reimbursement not found.');
    }

    if (reimbursement.reimb_status !== ReimbursementStatus.APPROVED) {
      throw new ConflictException(
        'Only approved reimbursements can be marked as paid.',
      );
    }

    if (reimbursement.is_paid) {
      throw new ConflictException('Reimbursement is already marked as paid.');
    }

    const updated = await this.reimbursementRepository.markPaid(
      reimbursement,
      adminId,
    );
    const amountLabel = `₹${Number(reimbursement.amount).toFixed(2)}`;
    const refLabel = `Claim ${reimbursement.id.slice(0, 8).toUpperCase()}`;

    await this.notificationService
      .broadcastAllChannels({
        user_id: reimbursement.employee_id,
        organization_id: reimbursement.organization_id,
        title: `Reimbursement Paid (${amountLabel})`,
        message: `Your reimbursement of ${amountLabel} for "${reimbursement.title}" has been paid.`,
        event_type: NotificationEventType.REIMBURSEMENT_PAID,
        metadata: {
          category: 'Reimbursement Payout',
          details: [
            { label: 'Claim', value: reimbursement.title },
            { label: 'Payout Amount', value: amountLabel },
            { label: 'Reference', value: refLabel },
          ],
          highlightTone: 'success',
          ctaLabel: 'View Payout History',
          ctaUrl: `${this.notificationService.getFrontendUrl()}/reimbursement/me`,
        },
      })
      .catch((err) => console.error(err));

    return updated;
  }
}
