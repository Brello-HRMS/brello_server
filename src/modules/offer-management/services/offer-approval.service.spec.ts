import { NotFoundException } from '@nestjs/common';
import { OfferApprovalService } from './offer-approval.service';
import { OfferApprovalStatus } from '../enums/offer-approval-status.enum';
import { OfferStatus } from '../enums/offer-status.enum';

describe('OfferApprovalService', () => {
  const user = {
    userId: 'approver-1',
    organizationId: 'org-1',
    enterpriseId: 'ent-1',
    appId: 'app-1',
    isPlatformAdmin: false,
  };

  it('scopes getSteps to caller organization and filters cross-org offers in getPendingForApprover', async () => {
    const stepRepo = {
      find: jest.fn(),
    };
    const offerRepo = {
      findOneByOrg: jest.fn().mockResolvedValueOnce(null),
    };
    const service = new OfferApprovalService(
      stepRepo as any,
      offerRepo as any,
      {} as any,
      {} as any,
    );

    await expect(service.getSteps(user, 'off-other')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(offerRepo.findOneByOrg).toHaveBeenCalledWith('off-other', 'org-1');

    stepRepo.find.mockResolvedValueOnce([
      {
        id: 'step-1',
        step_order: 1,
        approval_status: OfferApprovalStatus.PENDING,
        offer: {
          id: 'off-1',
          organization_id: 'org-1',
          offer_status: OfferStatus.PENDING_APPROVAL,
          current_approval_step: 1,
        },
      },
      {
        id: 'step-2',
        step_order: 1,
        approval_status: OfferApprovalStatus.PENDING,
        offer: {
          id: 'off-other',
          organization_id: 'org-2',
          offer_status: OfferStatus.PENDING_APPROVAL,
          current_approval_step: 1,
        },
      },
    ]);

    const pending = await service.getPendingForApprover(user);
    expect(stepRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          approver_id: 'approver-1',
          organization_id: 'org-1',
        }),
      }),
    );
    expect(pending).toHaveLength(1);
    expect(pending[0].offer.id).toBe('off-1');
  });
});
