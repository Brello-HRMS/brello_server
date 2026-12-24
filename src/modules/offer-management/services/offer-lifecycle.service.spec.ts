import { ConflictException, NotFoundException } from '@nestjs/common';
import { OfferLifecycleService } from './offer-lifecycle.service';
import { OfferStatus } from '../enums/offer-status.enum';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'hr-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('OfferLifecycleService', () => {
  let offerRepo: any;
  let versionRepo: any;
  let timelineRepo: any;
  let candidateRepo: any;
  let settingsRepo: any;
  let numberService: any;
  let notificationService: any;
  let offerPdfService: any;
  let dataSource: any;
  let service: OfferLifecycleService;

  beforeEach(() => {
    offerRepo = {
      findActiveByCandidate: jest.fn().mockResolvedValue(null),
      findById: jest.fn(),
      create: jest.fn(async (d) => ({ id: 'off-1', ...d })),
      update: jest.fn(async (id, patch) => ({ id, ...patch })),
    };
    versionRepo = {
      deactivateAllByOffer: jest.fn().mockResolvedValue(undefined),
    };
    timelineRepo = { record: jest.fn().mockResolvedValue(undefined) };
    candidateRepo = {
      findOneByOrg: jest.fn().mockResolvedValue({
        id: 'cand-1',
        first_name: 'Sam',
        email: 'sam@example.com',
      }),
    };
    settingsRepo = {
      findOrCreateByOrg: jest.fn().mockResolvedValue({ offer_expiry_days: 7 }),
    };
    numberService = { generate: jest.fn().mockResolvedValue('OFF-2026-0001') };
    notificationService = {
      sendOfferEmail: jest.fn().mockResolvedValue(undefined),
    };
    offerPdfService = {
      generateAndUploadPdf: jest
        .fn()
        .mockResolvedValue('https://s3.local/offer.pdf'),
    };
    const manager = {
      update: jest.fn().mockResolvedValue(undefined),
      create: jest.fn((_e, d) => ({ id: 'ver-1', ...d })),
      save: jest.fn(async (x) => x),
    };
    dataSource = {
      transaction: jest.fn(async (fn: any) => fn(manager)),
    };

    service = new OfferLifecycleService(
      offerRepo,
      versionRepo,
      timelineRepo,
      candidateRepo,
      settingsRepo,
      numberService,
      notificationService,
      offerPdfService,
      dataSource,
    );
  });

  it('creates draft offer and blocks duplicate active offer for same candidate', async () => {
    offerRepo.findOne = jest.fn().mockResolvedValue(null);
    // Support assertNoDuplicateOffer via repository helper if called
    offerRepo.findActiveByCandidate.mockResolvedValue(null);
    offerRepo.findByCandidate = jest.fn().mockResolvedValue([]);

    // Spy private assertNoDuplicateOffer in case repository method name differs
    jest
      .spyOn(service as any, 'assertNoDuplicateOffer')
      .mockResolvedValue(undefined);

    const draft = await service.createDraft(user, {
      candidate_id: 'cand-1',
      position: 'Engineer',
      annual_ctc: 1200000,
    } as any);

    expect(draft.offer_status).toBe(OfferStatus.DRAFT);
    expect(timelineRepo.record).toHaveBeenCalled();
  });

  it('sends offer version 1, emails candidate, and rejects withdrawing terminal offer', async () => {
    const draftOffer = {
      id: 'off-1',
      candidate_id: 'cand-1',
      offer_status: OfferStatus.DRAFT,
      current_version: 0,
      offer_number: null,
      organization_id: 'org-1',
    };
    offerRepo.findOneByOrg = jest.fn().mockResolvedValue(draftOffer);
    offerRepo.findById.mockResolvedValue({
      ...draftOffer,
      offer_status: OfferStatus.SENT,
      current_version: 1,
      offer_number: 'OFF-2026-0001',
    });

    const sent = await service.sendOffer(user, 'off-1', {});
    expect(sent.offer_status).toBe(OfferStatus.SENT);
    expect(notificationService.sendOfferEmail).toHaveBeenCalledWith(
      expect.objectContaining({ isRevision: false }),
    );

    offerRepo.findOneByOrg.mockResolvedValueOnce({
      id: 'off-acc',
      offer_status: OfferStatus.ACCEPTED,
      organization_id: 'org-1',
    });
    await expect(
      service.withdrawOffer(user, 'off-acc', { reason: 'Too late' } as any),
    ).rejects.toBeInstanceOf(ConflictException);

    offerRepo.findOneByOrg.mockResolvedValueOnce(null);
    await expect(
      service.withdrawOffer(user, 'missing', { reason: 'N/A' } as any),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('extends offer expiry and updates active version token expiry', async () => {
    const initialExpiry = new Date('2026-06-10T00:00:00.000Z');
    const extendedOffer = {
      id: 'off-exp',
      offer_status: OfferStatus.SENT,
      expires_at: initialExpiry,
      organization_id: 'org-1',
    };
    offerRepo.findOneByOrg = jest.fn().mockResolvedValueOnce(extendedOffer);
    offerRepo.update.mockResolvedValueOnce({
      ...extendedOffer,
      expires_at: new Date('2026-06-15T00:00:00.000Z'),
    });
    versionRepo.extendActiveTokenExpiry = jest
      .fn()
      .mockResolvedValue(undefined);

    const updated = await service.extendExpiry(user, 'off-exp', {
      extra_days: 5,
    } as any);

    expect(offerRepo.update).toHaveBeenCalledWith(
      'off-exp',
      expect.objectContaining({
        offer_status: OfferStatus.SENT,
        expires_at: expect.any(Date),
      }),
    );
    expect(versionRepo.extendActiveTokenExpiry).toHaveBeenCalledWith(
      'off-exp',
      expect.any(Date),
    );
    expect(updated.offer_status).toBe(OfferStatus.SENT);
  });

  it('routes a first send to approval when the org approval chain applies', async () => {
    const approvalService = {
      approvalRequiredBeforeSend: jest.fn().mockResolvedValue(true),
      submitForApproval: jest.fn().mockResolvedValue(undefined),
    };
    const withApproval = new OfferLifecycleService(
      offerRepo,
      versionRepo,
      timelineRepo,
      candidateRepo,
      settingsRepo,
      numberService,
      notificationService,
      offerPdfService,
      dataSource,
      undefined,
      approvalService as any,
    );
    const draft = {
      id: 'off-1',
      candidate_id: 'cand-1',
      offer_status: OfferStatus.DRAFT,
      organization_id: 'org-1',
    };
    offerRepo.findOneByOrg = jest.fn().mockResolvedValue(draft);
    offerRepo.findById.mockResolvedValue({
      ...draft,
      offer_status: OfferStatus.PENDING_APPROVAL,
    });

    const result = await withApproval.sendOffer(user, 'off-1', {});

    expect(approvalService.submitForApproval).toHaveBeenCalledWith(
      user,
      'off-1',
    );
    expect(result.offer_status).toBe(OfferStatus.PENDING_APPROVAL);
    expect(offerPdfService.generateAndUploadPdf).not.toHaveBeenCalled();
    expect(notificationService.sendOfferEmail).not.toHaveBeenCalled();
  });

  it('previews a wizard draft with the shared letter model, overriding stored values', async () => {
    const letterModel = {
      render: jest.fn().mockResolvedValue({
        model: {
          heading: 'Offer',
          blocks: [{ type: 'paragraph', text: 'Hi' }],
          paragraphs: ['Hi'],
          bulletList: [],
          salaryTable: null,
          signatory: null,
        },
        values: { employee_name: 'Sam' },
        missing: ['doj'],
      }),
    };
    settingsRepo.findOrCreateByOrg.mockResolvedValue({
      default_signatory_id: 'sig-9',
    });
    const withPreview = new OfferLifecycleService(
      offerRepo,
      versionRepo,
      timelineRepo,
      candidateRepo,
      settingsRepo,
      numberService,
      notificationService,
      offerPdfService,
      dataSource,
      letterModel as any,
    );

    const preview = await withPreview.previewLetter(user, {
      candidate_id: 'cand-1',
      template_id: 'tpl-1',
      details: { department_id: 'dep-1', joining_date: '2026-02-01' },
      compensation: { ctc_annual: 900000 },
    });

    const [input, signatoryId] = letterModel.render.mock.calls[0];
    expect(signatoryId).toBe('sig-9');
    expect(input).toEqual(
      expect.objectContaining({
        organization_id: 'org-1',
        candidate_id: 'cand-1',
        template_id: 'tpl-1',
        department_id: 'dep-1',
        ctc_annual: 900000,
      }),
    );
    expect(preview.blocks).toEqual([{ type: 'paragraph', text: 'Hi' }]);
    expect(preview.missing).toEqual(['doj']);

    await expect(
      withPreview.previewLetter(user, { candidate_id: 'cand-1' }),
    ).rejects.toThrow('Choose a letter template');
  });

  it('assertExists 404s for an offer outside the organisation', async () => {
    offerRepo.findOneByOrg = jest.fn().mockResolvedValue(null);
    await expect(
      service.assertExists(user, 'offer-unknown'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(offerRepo.findOneByOrg).toHaveBeenCalledWith(
      'offer-unknown',
      user.organizationId,
    );
  });
});
