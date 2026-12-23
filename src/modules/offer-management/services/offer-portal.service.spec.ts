import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { OfferPortalService } from './offer-portal.service';
import { OfferStatus } from '../enums/offer-status.enum';

describe('OfferPortalService', () => {
  let versionRepo: any;
  let offerRepo: any;
  let timelineRepo: any;
  let candidateRepo: any;
  let settingsRepo: any;
  let notificationService: any;
  let offerPdfService: any;
  let companyPolicyService: any;
  let configService: any;
  let documentService: any;
  let service: OfferPortalService;

  beforeEach(() => {
    versionRepo = {
      findByToken: jest.fn(),
      update: jest.fn().mockResolvedValue(undefined),
    };
    offerRepo = {
      findOneByOrg: jest.fn(),
      update: jest.fn().mockResolvedValue(undefined),
    };
    timelineRepo = { record: jest.fn().mockResolvedValue(undefined) };
    candidateRepo = {
      findOneByOrg: jest.fn().mockResolvedValue({
        id: 'cand-1',
        first_name: 'Asha',
        last_name: 'Rao',
      }),
      update: jest.fn().mockResolvedValue(undefined),
    };
    settingsRepo = { findOrCreateByOrg: jest.fn().mockResolvedValue({}) };
    notificationService = {
      notifyHrOfferViewed: jest.fn().mockResolvedValue(undefined),
      notifyHrOfferAccepted: jest.fn().mockResolvedValue(undefined),
      notifyHrOfferRejected: jest.fn().mockResolvedValue(undefined),
      notifyHrChangeRequested: jest.fn().mockResolvedValue(undefined),
      sendAcceptanceConfirmationEmail: jest.fn().mockResolvedValue(undefined),
    };
    offerPdfService = { generateAcceptedPdf: jest.fn() };
    companyPolicyService = { findByIdsForOrg: jest.fn().mockResolvedValue([]) };
    configService = { get: jest.fn((_k: string, d?: any) => d) };
    documentService = {
      uploadDocument: jest.fn().mockResolvedValue({ id: 'doc-1' }),
      buildViewUrl: jest.fn(() => '/documents/doc-1'),
    };

    service = new OfferPortalService(
      versionRepo,
      offerRepo,
      timelineRepo,
      candidateRepo,
      settingsRepo,
      notificationService,
      offerPdfService,
      companyPolicyService,
      configService,
      documentService,
    );
  });

  it('rejects blank, inactive, expired, or withdrawn offer portal tokens', async () => {
    await expect(service.getPortalData('   ')).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    versionRepo.findByToken.mockResolvedValueOnce({ is_active: false });
    await expect(service.getPortalData('tok-inact')).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    versionRepo.findByToken.mockResolvedValueOnce({
      is_active: true,
      offer_id: 'off-1',
      organization_id: 'org-1',
      token_expires_at: new Date(Date.now() - 60_000),
    });
    offerRepo.findOneByOrg.mockResolvedValueOnce({
      id: 'off-1',
      offer_status: OfferStatus.SENT,
    });
    await expect(service.getPortalData('tok-exp')).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    versionRepo.findByToken.mockResolvedValueOnce({
      is_active: true,
      offer_id: 'off-w',
      organization_id: 'org-1',
    });
    offerRepo.findOneByOrg.mockResolvedValueOnce({
      id: 'off-w',
      offer_status: OfferStatus.WITHDRAWN,
    });
    await expect(service.getPortalData('tok-w')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('blocks duplicate accept/reject/requestChanges on terminal offers and blocks pre-acceptance uploads', async () => {
    versionRepo.findByToken.mockResolvedValue({
      id: 'ver-1',
      is_active: true,
      offer_id: 'off-acc',
      organization_id: 'org-1',
      enterprise_id: 'ent-1',
    });
    offerRepo.findOneByOrg.mockResolvedValue({
      id: 'off-acc',
      candidate_id: 'cand-1',
      organization_id: 'org-1',
      enterprise_id: 'ent-1',
      offer_status: OfferStatus.ACCEPTED,
    });

    await expect(
      service.accept({ access_token: 'tok-ok' } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.reject({ access_token: 'tok-ok', reason: 'Other job' } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.requestChanges({
        access_token: 'tok-ok',
        comments: 'Edit',
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);

    offerRepo.findOneByOrg.mockResolvedValueOnce({
      id: 'off-sent',
      candidate_id: 'cand-1',
      organization_id: 'org-1',
      enterprise_id: 'ent-1',
      offer_status: OfferStatus.SENT,
    });
    await expect(
      service.uploadOnboardingDocument('tok-ok', 'PAN', {
        buffer: Buffer.from('x'),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('returns organisation name and logo for portal branding, and survives a missing profile', async () => {
    const withBranding = new OfferPortalService(
      versionRepo,
      offerRepo,
      timelineRepo,
      candidateRepo,
      settingsRepo,
      notificationService,
      offerPdfService,
      companyPolicyService,
      configService,
      {
        buildViewUrl: jest.fn(() => '/api/v1/documents/logo-1/view?sig=x'),
      } as any,
      {
        findByOrganizationId: jest
          .fn()
          .mockResolvedValueOnce({ name: 'Acme', logo: { id: 'logo-1' } })
          .mockRejectedValueOnce(new Error('not found')),
      } as any,
    );

    await expect(
      withBranding.getOrganizationBranding('org-1'),
    ).resolves.toEqual({
      name: 'Acme',
      logo_url: '/api/v1/documents/logo-1/view?sig=x',
    });
    await expect(
      withBranding.getOrganizationBranding('org-2'),
    ).resolves.toEqual({ name: null, logo_url: null });
  });
});
