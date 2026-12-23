import { NotFoundException } from '@nestjs/common';
import { ConflictException } from '@nestjs/common';
import {
  applicableApprovalChain,
  OfferApprovalService,
} from './offer-approval.service';
import { OfferTimelineEvent } from '../enums/offer-timeline-event.enum';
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

  describe('approval chain', () => {
    it('applies entries without a threshold and those the CTC exceeds', () => {
      const chain = [
        { role_name: 'Manager' },
        { role_name: 'Finance', requires_at_ctc_above: 1000000 },
        { role_name: 'CEO', requires_at_ctc_above: 5000000 },
      ];
      expect(
        applicableApprovalChain(chain, 1200000).map((c) => c.role_name),
      ).toEqual(['Manager', 'Finance']);
      expect(
        applicableApprovalChain(chain, '800000.00').map((c) => c.role_name),
      ).toEqual(['Manager']);
      expect(
        applicableApprovalChain(chain, null).map((c) => c.role_name),
      ).toEqual(['Manager']);
      expect(applicableApprovalChain(undefined, 1)).toEqual([]);
    });

    function setup(opts: {
      chain: any[];
      roleUsers: Record<string, string[]>;
      existingSteps?: any[];
    }) {
      let steps: any[] = opts.existingSteps ?? [];
      const qbState: { role?: string } = {};
      const qb: any = {
        innerJoin: jest.fn(() => qb),
        select: jest.fn(() => qb),
        where: jest.fn(() => qb),
        andWhere: jest.fn((sql: string, params?: any) => {
          if (params?.roleName) qbState.role = params.roleName.toLowerCase();
          if (params?.roleId) qbState.role = params.roleId;
          return qb;
        }),
        orderBy: jest.fn(() => qb),
        getRawMany: jest.fn(async () =>
          (opts.roleUsers[qbState.role!] ?? []).map((user_id) => ({
            user_id,
          })),
        ),
      };
      const stepRepo = {
        find: jest.fn(async () =>
          [...steps].sort((a, b) => a.step_order - b.step_order),
        ),
        create: jest.fn((d) => d),
        save: jest.fn(async (rows: any[]) => {
          steps = rows.map((r, i) => ({
            id: `step-${i + 1}`,
            approval_status: OfferApprovalStatus.PENDING,
            ...r,
          }));
          return steps;
        }),
        update: jest.fn(async (criteria: any, patch: any) => {
          steps = steps.map((s) =>
            (criteria.offer_id && s.offer_id === criteria.offer_id) ||
            s.id === criteria
              ? { ...s, ...patch }
              : s,
          );
        }),
        manager: {
          getRepository: jest.fn(() => ({
            createQueryBuilder: jest.fn(() => qb),
          })),
        },
      };
      let offer: any = {
        id: 'off-1',
        organization_id: 'org-1',
        enterprise_id: 'ent-1',
        offer_status: OfferStatus.DRAFT,
        ctc_annual: 1500000,
        offer_number: null,
        sent_at: null,
        requires_approval: false,
        current_approval_step: null,
        modified_by: 'hr-1',
      };
      const offerRepo = {
        findOneByOrg: jest.fn(async () => offer),
        update: jest.fn(async (_id: string, patch: any) => {
          offer = { ...offer, ...patch };
        }),
      };
      const timelineRepo = { record: jest.fn() };
      const notificationService = {
        notifyApprover: jest.fn(),
        notifyHrApprovalCompleted: jest.fn(),
      };
      const settingsRepo = {
        findOrCreateByOrg: jest
          .fn()
          .mockResolvedValue({ approval_chain: opts.chain }),
      };
      const service = new OfferApprovalService(
        stepRepo as any,
        offerRepo as any,
        timelineRepo as any,
        notificationService as any,
        settingsRepo as any,
      );
      return {
        service,
        getOffer: () => offer,
        getSteps: () => steps,
        notificationService,
        timelineRepo,
      };
    }

    const hr = { ...user, userId: 'hr-1' };

    it('creates steps from the chain on submit, then advances step by step to APPROVED', async () => {
      const ctx = setup({
        chain: [
          { role_name: 'Manager' },
          { role_name: 'Finance', requires_at_ctc_above: 1000000 },
          { role_name: 'CEO', requires_at_ctc_above: 9000000 },
        ],
        roleUsers: { manager: ['hr-1', 'mgr-1'], finance: ['fin-1'] },
      });

      expect(await ctx.service.approvalRequiredBeforeSend(ctx.getOffer())).toBe(
        true,
      );

      await ctx.service.submitForApproval(hr, 'off-1');

      expect(
        ctx.getSteps().map((s) => [s.step_order, s.role_name, s.approver_id]),
      ).toEqual([
        [1, 'Manager', 'mgr-1'], // submitter skipped when someone else holds the role
        [2, 'Finance', 'fin-1'],
      ]);
      expect(ctx.getOffer()).toEqual(
        expect.objectContaining({
          offer_status: OfferStatus.PENDING_APPROVAL,
          current_approval_step: 1,
          requires_approval: true,
        }),
      );
      expect(ctx.notificationService.notifyApprover).toHaveBeenLastCalledWith(
        'mgr-1',
        'off-1',
        'org-1',
      );

      await ctx.service.approve({ ...user, userId: 'mgr-1' }, 'off-1', {});
      expect(ctx.getOffer().current_approval_step).toBe(2);
      expect(ctx.notificationService.notifyApprover).toHaveBeenLastCalledWith(
        'fin-1',
        'off-1',
        'org-1',
      );

      await ctx.service.approve({ ...user, userId: 'fin-1' }, 'off-1', {});
      expect(ctx.getOffer().offer_status).toBe(OfferStatus.APPROVED);
      expect(ctx.getOffer().current_approval_step).toBeNull();
      expect(ctx.timelineRepo.record).toHaveBeenLastCalledWith(
        expect.objectContaining({
          event: OfferTimelineEvent.APPROVAL_COMPLETED,
        }),
      );
    });

    it('refuses the wrong approver', async () => {
      const ctx = setup({
        chain: [{ role_name: 'Manager' }],
        roleUsers: { manager: ['mgr-1'] },
      });
      await ctx.service.submitForApproval(hr, 'off-1');
      await expect(
        ctx.service.approve({ ...user, userId: 'someone' }, 'off-1', {}),
      ).rejects.toThrow('not the assigned approver');
    });

    it('fails clearly when nobody holds a chain role', async () => {
      const ctx = setup({
        chain: [{ role_name: 'Finance' }],
        roleUsers: {},
      });
      await expect(
        ctx.service.submitForApproval(hr, 'off-1'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(ctx.getOffer().offer_status).toBe(OfferStatus.DRAFT);
    });

    it('resets earlier decisions when resubmitting after a rejection', async () => {
      const ctx = setup({
        chain: [{ role_name: 'Manager' }],
        roleUsers: { manager: ['mgr-1'] },
      });
      await ctx.service.submitForApproval(hr, 'off-1');
      await ctx.service.reject({ ...user, userId: 'mgr-1' }, 'off-1', {
        comment: 'Too high',
      });
      expect(ctx.getOffer().offer_status).toBe(OfferStatus.DRAFT);

      await ctx.service.submitForApproval(hr, 'off-1');
      expect(ctx.getSteps()).toHaveLength(1);
      expect(ctx.getSteps()[0].approval_status).toBe(
        OfferApprovalStatus.PENDING,
      );
      expect(ctx.getOffer().offer_status).toBe(OfferStatus.PENDING_APPROVAL);
    });

    it('does not require approval when no chain entry applies or the offer was already sent', async () => {
      const ctx = setup({
        chain: [{ role_name: 'CEO', requires_at_ctc_above: 9000000 }],
        roleUsers: {},
      });
      expect(await ctx.service.approvalRequiredBeforeSend(ctx.getOffer())).toBe(
        false,
      );
      const ctx2 = setup({ chain: [{ role_name: 'Manager' }], roleUsers: {} });
      expect(
        await ctx2.service.approvalRequiredBeforeSend({
          ...ctx2.getOffer(),
          sent_at: new Date(),
        }),
      ).toBe(false);
    });
  });
});
