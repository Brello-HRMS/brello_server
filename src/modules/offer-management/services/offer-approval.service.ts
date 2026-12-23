import {
  Injectable,
  NotFoundException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { OfferApprovalStep } from '../entities/offer-approval-step.entity';
import { OfferRepository } from '../repositories/offer.repository';
import { OfferTimelineRepository } from '../repositories/offer-timeline.repository';
import { OfferNotificationService } from './offer-notification.service';
import { OfferStatus } from '../enums/offer-status.enum';
import { OfferApprovalStatus } from '../enums/offer-approval-status.enum';
import { OfferTimelineEvent } from '../enums/offer-timeline-event.enum';
import {
  ApproveOfferStepDto,
  RejectOfferStepDto,
  AddApprovalStepDto,
} from '../dto/offer-approval.dto';
import type { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { OfferSettingsRepository } from '../repositories/offer-settings.repository';
import type { OfferSettings } from '../entities/offer-settings.entity';
import type { Offer } from '../entities/offer.entity';
import { UserRoleMap } from '../../rbac/entities/user-role-map.entity';
import { Status } from '../../../common/enums';

export type ApprovalChainItem = OfferSettings['approval_chain'][number];

/**
 * The chain entries that apply to an offer: entries without a CTC threshold
 * always apply; thresholded entries apply only when the offer's annual CTC is
 * strictly above the threshold. Order is preserved.
 */
export function applicableApprovalChain(
  chain: ApprovalChainItem[] | null | undefined,
  ctcAnnual: number | string | null | undefined,
): ApprovalChainItem[] {
  const ctc =
    ctcAnnual === null || ctcAnnual === undefined || ctcAnnual === ''
      ? null
      : Number(ctcAnnual);
  return (chain ?? []).filter((item) => {
    if (!item?.role_name && !item?.role_id) return false;
    const threshold = item.requires_at_ctc_above;
    if (threshold === null || threshold === undefined) return true;
    return ctc !== null && !Number.isNaN(ctc) && ctc > Number(threshold);
  });
}

@Injectable()
export class OfferApprovalService {
  constructor(
    @InjectRepository(OfferApprovalStep)
    private readonly stepRepo: Repository<OfferApprovalStep>,
    private readonly offerRepo: OfferRepository,
    private readonly timelineRepo: OfferTimelineRepository,
    private readonly notificationService: OfferNotificationService,
    private readonly settingsRepo?: OfferSettingsRepository,
  ) {}

  /** Whether sending this offer must go through approval first (chain applies, never sent, not yet approved). */
  async approvalRequiredBeforeSend(offer: Offer): Promise<boolean> {
    if (offer.offer_status !== OfferStatus.DRAFT || offer.sent_at) return false;
    if (offer.requires_approval) return true;
    if (!this.settingsRepo) return false;
    const settings = await this.settingsRepo.findOrCreateByOrg(
      offer.organization_id,
      offer.enterprise_id,
    );
    return (
      applicableApprovalChain(settings.approval_chain, offer.ctc_annual)
        .length > 0
    );
  }

  async getSteps(
    user: LoggedInUser,
    offerId: string,
  ): Promise<OfferApprovalStep[]> {
    await this.findOffer(user, offerId);
    return this.stepRepo.find({
      where: { offer_id: offerId },
      order: { step_order: 'ASC' },
    });
  }

  async getPendingForApprover(
    user: LoggedInUser,
  ): Promise<{ step: OfferApprovalStep; offer: any }[]> {
    const steps = await this.stepRepo.find({
      where: {
        approver_id: user.userId,
        organization_id: user.organizationId,
        approval_status: OfferApprovalStatus.PENDING,
      },
      relations: ['offer', 'offer.candidate'],
      order: { created_at: 'DESC' },
    });

    // Only return steps where the offer is actually pending this specific step
    return steps
      .filter(
        (s) =>
          s.offer &&
          s.offer.organization_id === user.organizationId &&
          s.offer.offer_status === OfferStatus.PENDING_APPROVAL &&
          s.offer.current_approval_step === s.step_order,
      )
      .map((s) => ({ step: s, offer: s.offer }));
  }

  async addStep(
    user: LoggedInUser,
    offerId: string,
    dto: AddApprovalStepDto,
  ): Promise<OfferApprovalStep> {
    const offer = await this.findOffer(user, offerId);
    if (offer.offer_status !== OfferStatus.DRAFT) {
      throw new ConflictException(
        'Approval steps can only be added to draft offers',
      );
    }

    const existingSteps = await this.getSteps(user, offerId);
    const stepOrder = dto.step_order ?? existingSteps.length + 1;

    const step = await this.stepRepo.save(
      this.stepRepo.create({
        offer_id: offerId,
        role_name: dto.role_name,
        approver_id: dto.approver_id,
        step_order: stepOrder,
        organization_id: user.organizationId,
        enterprise_id: user.enterpriseId,
      } as Partial<OfferApprovalStep>),
    );

    await this.offerRepo.update(offerId, { requires_approval: true });

    return step;
  }

  async submitForApproval(user: LoggedInUser, offerId: string): Promise<void> {
    const offer = await this.findOffer(user, offerId);
    if (offer.offer_status !== OfferStatus.DRAFT) {
      throw new ConflictException(
        'Only draft offers can be submitted for approval',
      );
    }

    let steps = await this.getSteps(user, offerId);
    if (steps.length === 0) {
      // No hand-picked steps — build them from the org's approval chain.
      steps = await this.createStepsFromChain(user, offer);
    } else if (
      steps.some((s) => s.approval_status !== OfferApprovalStatus.PENDING)
    ) {
      // Resubmission after a rejection: every step decides again. The
      // previous round's decisions stay on the timeline.
      await this.stepRepo.update(
        { offer_id: offerId },
        {
          approval_status: OfferApprovalStatus.PENDING,
          comment: null,
          actioned_at: null,
        },
      );
      steps = await this.getSteps(user, offerId);
    }

    if (steps.length === 0) {
      throw new ConflictException(
        'No approval steps configured for this offer',
      );
    }

    const firstStep = steps[0];
    await this.offerRepo.update(offerId, {
      offer_status: OfferStatus.PENDING_APPROVAL,
      current_approval_step: firstStep.step_order,
      requires_approval: true,
      modified_by: user.userId,
    });

    await this.timelineRepo.record({
      offer_id: offerId,
      event: OfferTimelineEvent.SUBMITTED_FOR_APPROVAL,
      label: 'Submitted for approval',
      actor_id: user.userId,
      organization_id: user.organizationId,
      enterprise_id: user.enterpriseId,
    });

    await this.notificationService.notifyApprover(
      firstStep.approver_id,
      offer.offer_number ?? offerId,
      user.organizationId,
    );
  }

  /**
   * Turns the applicable approval-chain entries into steps, one per entry,
   * each assigned to a user holding that role (someone other than the
   * submitter when possible).
   */
  private async createStepsFromChain(
    user: LoggedInUser,
    offer: Offer,
  ): Promise<OfferApprovalStep[]> {
    if (!this.settingsRepo) return [];
    const settings = await this.settingsRepo.findOrCreateByOrg(
      user.organizationId,
      user.enterpriseId,
    );
    const chain = applicableApprovalChain(
      settings.approval_chain,
      offer.ctc_annual,
    );
    if (chain.length === 0) return [];

    const toCreate: Partial<OfferApprovalStep>[] = [];
    for (const [index, item] of chain.entries()) {
      const approverId = await this.findApproverForRole(
        user.organizationId,
        item,
        user.userId,
      );
      if (!approverId) {
        throw new ConflictException(
          `Nobody has the "${item.role_name}" role, so this offer can't be approved. Give someone that role or change the approval chain in Offer settings.`,
        );
      }
      toCreate.push({
        offer_id: offer.id,
        role_name: item.role_name,
        approver_id: approverId,
        step_order: index + 1,
        organization_id: user.organizationId,
        enterprise_id: user.enterpriseId,
      });
    }

    await this.stepRepo.save(toCreate.map((s) => this.stepRepo.create(s)));
    return this.getSteps(user, offer.id);
  }

  /** Active users in the org holding the chain entry's role; prefers someone other than the submitter. */
  async findApproverForRole(
    organizationId: string,
    item: ApprovalChainItem,
    submitterId: string,
  ): Promise<string | null> {
    const qb = this.stepRepo.manager
      .getRepository(UserRoleMap)
      .createQueryBuilder('urm')
      .innerJoin('urm.role', 'role')
      .innerJoin('urm.user', 'u')
      .select('urm.user_id', 'user_id')
      .where('urm.organization_id = :organizationId', { organizationId })
      .andWhere('u.status = :active', { active: Status.ACTIVE })
      .orderBy('urm.created_at', 'ASC');

    if (item.role_id) {
      qb.andWhere('role.id = :roleId', { roleId: item.role_id });
    } else {
      qb.andWhere('LOWER(role.name) = LOWER(:roleName)', {
        roleName: item.role_name,
      });
    }

    const rows = await qb.getRawMany<{ user_id: string }>();
    const ids = [...new Set(rows.map((r) => r.user_id))];
    return ids.find((id) => id !== submitterId) ?? ids[0] ?? null;
  }

  async approve(
    user: LoggedInUser,
    offerId: string,
    dto: ApproveOfferStepDto,
  ): Promise<void> {
    const { step, offer } = await this.findCurrentStep(user, offerId);

    await this.stepRepo.update(step.id, {
      approval_status: OfferApprovalStatus.APPROVED,
      comment: dto.comment ?? null,
      actioned_at: new Date(),
    });

    const allSteps = await this.getSteps(user, offerId);
    const nextStep = allSteps.find(
      (s) =>
        s.step_order > step.step_order &&
        s.approval_status === OfferApprovalStatus.PENDING,
    );

    if (nextStep) {
      await this.offerRepo.update(offerId, {
        current_approval_step: nextStep.step_order,
      });
      await this.notificationService.notifyApprover(
        nextStep.approver_id,
        offer.offer_number ?? offerId,
        user.organizationId,
      );
    } else {
      // All steps approved
      await this.offerRepo.update(offerId, {
        offer_status: OfferStatus.APPROVED,
        current_approval_step: null,
      });
      const hrUserId = offer.modified_by ?? user.userId;
      await this.notificationService.notifyHrApprovalCompleted({
        hrUserId,
        organizationId: user.organizationId,
        offerNumber: offer.offer_number ?? offerId,
        approved: true,
        comment: dto.comment,
      });
    }

    await this.timelineRepo.record({
      offer_id: offerId,
      event: OfferTimelineEvent.APPROVAL_STEP_APPROVED,
      label: `Step ${step.step_order} approved by ${step.role_name}`,
      actor_id: user.userId,
      organization_id: user.organizationId,
      enterprise_id: user.enterpriseId,
    });

    if (!nextStep) {
      await this.timelineRepo.record({
        offer_id: offerId,
        event: OfferTimelineEvent.APPROVAL_COMPLETED,
        label: 'All approvals done — ready to send',
        actor_id: user.userId,
        organization_id: user.organizationId,
        enterprise_id: user.enterpriseId,
      });
    }
  }

  async reject(
    user: LoggedInUser,
    offerId: string,
    dto: RejectOfferStepDto,
  ): Promise<void> {
    const { step, offer } = await this.findCurrentStep(user, offerId);

    await this.stepRepo.update(step.id, {
      approval_status: OfferApprovalStatus.REJECTED,
      comment: dto.comment,
      actioned_at: new Date(),
    });

    await this.offerRepo.update(offerId, {
      offer_status: OfferStatus.DRAFT,
      current_approval_step: null,
    });

    const hrUserId = offer.modified_by ?? user.userId;
    await this.notificationService.notifyHrApprovalCompleted({
      hrUserId,
      organizationId: user.organizationId,
      offerNumber: offer.offer_number ?? offerId,
      approved: false,
      comment: dto.comment,
    });

    await this.timelineRepo.record({
      offer_id: offerId,
      event: OfferTimelineEvent.APPROVAL_STEP_REJECTED,
      label: `Step ${step.step_order} rejected by ${step.role_name}: ${dto.comment}`,
      actor_id: user.userId,
      organization_id: user.organizationId,
      enterprise_id: user.enterpriseId,
    });
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private async findOffer(user: LoggedInUser, offerId: string) {
    const offer = await this.offerRepo.findOneByOrg(
      offerId,
      user.organizationId,
    );
    if (!offer) throw new NotFoundException(`Offer "${offerId}" not found`);
    return offer;
  }

  private async findCurrentStep(user: LoggedInUser, offerId: string) {
    const offer = await this.findOffer(user, offerId);
    if (offer.offer_status !== OfferStatus.PENDING_APPROVAL) {
      throw new ConflictException('Offer is not pending approval');
    }

    const steps = await this.getSteps(user, offerId);
    const step = steps.find(
      (s) => s.step_order === offer.current_approval_step,
    );
    if (!step) throw new NotFoundException('Approval step not found');

    if (step.approver_id !== user.userId) {
      throw new ForbiddenException(
        'You are not the assigned approver for this step',
      );
    }

    return { step, offer };
  }
}
