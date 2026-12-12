import { NotFoundException } from '@nestjs/common';
import { EmailIntegrationService } from './email-integration.service';
import { EmailProvider } from '../enums/email-provider.enum';
import { Status } from '../../../common/enums';
import { LoggedInUser } from '../../auth/interfaces/logged-in-user.interface';
import { EmailIntegration } from '../entities/email-integration.entity';

const user: LoggedInUser = {
  userId: 'user-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

const makeIntegration = (
  overrides: Partial<EmailIntegration> = {},
): EmailIntegration =>
  ({
    id: 'int-1',
    provider: EmailProvider.GMAIL,
    email: 'hr@acme.com',
    display_name: 'Acme HR',
    google_sub: 'sub-1',
    refresh_token_encrypted: 'enc-token',
    scope: 'https://www.googleapis.com/auth/gmail.send',
    token_expires_at: null,
    is_active: false,
    status: Status.ACTIVE,
    organization_id: 'org-1',
    enterprise_id: 'ent-1',
    connected_by: 'user-1',
    last_used_at: null,
    created_at: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  }) as EmailIntegration;

describe('EmailIntegrationService', () => {
  let repository: any;
  let encryption: any;
  let googleOAuth: any;
  let gmailSender: any;
  let configService: any;
  let service: EmailIntegrationService;

  beforeEach(() => {
    repository = {
      findAllForOrg: jest.fn().mockResolvedValue([]),
      findByEmailForOrg: jest.fn().mockResolvedValue(null),
      findByIdForOrg: jest.fn().mockResolvedValue(null),
      deactivateAllForOrg: jest.fn().mockResolvedValue(undefined),
      update: jest.fn().mockResolvedValue(undefined),
      create: jest.fn(async (data) => ({ id: 'int-new', ...data })),
    };
    encryption = {
      encrypt: jest.fn((val: string) => `enc:${val}`),
      decrypt: jest.fn((val: string) => val.replace(/^enc:/, '')),
    };
    googleOAuth = {
      buildState: jest.fn(() => 'signed-state'),
      generateAuthUrl: jest.fn(
        (state: string) =>
          `https://accounts.google.com/o/oauth2/auth?state=${state}`,
      ),
      verifyState: jest.fn(() => ({
        organizationId: 'org-1',
        enterpriseId: 'ent-1',
        userId: 'user-1',
      })),
      exchangeCodeForTokens: jest.fn().mockResolvedValue({
        email: 'hr@acme.com',
        refreshToken: 'raw-refresh',
        displayName: 'Acme HR',
        googleSub: 'sub-123',
        scope: 'gmail.send',
        expiryDate: new Date('2026-12-31T00:00:00Z'),
      }),
      revokeToken: jest.fn().mockResolvedValue(undefined),
    };
    gmailSender = {
      sendViaIntegration: jest.fn().mockResolvedValue(undefined),
    };
    configService = {
      get: jest.fn(() => 'https://app.brello.io/integration/email/'),
    };

    service = new EmailIntegrationService(
      repository,
      encryption,
      googleOAuth,
      gmailSender,
      configService,
    );
  });

  describe('list', () => {
    it('returns sanitized response DTOs without secrets', async () => {
      repository.findAllForOrg.mockResolvedValue([
        makeIntegration({ is_active: true }),
      ]);

      const result = await service.list(user);

      expect(repository.findAllForOrg).toHaveBeenCalledWith('org-1');
      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        id: 'int-1',
        provider: EmailProvider.GMAIL,
        email: 'hr@acme.com',
        display_name: 'Acme HR',
        is_active: true,
        status: Status.ACTIVE,
        last_used_at: null,
        connected_by: 'user-1',
        created_at: new Date('2026-01-01T00:00:00Z'),
      });
      expect((result[0] as any).refresh_token_encrypted).toBeUndefined();
    });
  });

  describe('getGoogleAuthUrl', () => {
    it('builds signed state and returns Google OAuth URL', () => {
      const result = service.getGoogleAuthUrl(user);

      expect(googleOAuth.buildState).toHaveBeenCalledWith({
        organizationId: 'org-1',
        enterpriseId: 'ent-1',
        userId: 'user-1',
      });
      expect(googleOAuth.generateAuthUrl).toHaveBeenCalledWith('signed-state');
      expect(result).toEqual({
        url: 'https://accounts.google.com/o/oauth2/auth?state=signed-state',
      });
    });
  });

  describe('handleGoogleCallback', () => {
    it('redirects with error when oauthError is returned by Google', async () => {
      const url = await service.handleGoogleCallback(
        undefined,
        undefined,
        'access_denied',
      );

      expect(url).toBe(
        'https://app.brello.io/integration/email?connected=error&reason=access_denied',
      );
    });

    it('redirects with missing_code_or_state when code or state is absent', async () => {
      await expect(
        service.handleGoogleCallback(undefined, 'state', undefined),
      ).resolves.toBe(
        'https://app.brello.io/integration/email?connected=error&reason=missing_code_or_state',
      );

      await expect(
        service.handleGoogleCallback('code', undefined, undefined),
      ).resolves.toBe(
        'https://app.brello.io/integration/email?connected=error&reason=missing_code_or_state',
      );
    });

    it('uses default frontendRedirectUrl when config is unset and catches verify/exchange failures', async () => {
      configService.get.mockReturnValue(undefined);
      const fallbackService = new EmailIntegrationService(
        repository,
        encryption,
        googleOAuth,
        gmailSender,
        configService,
      );

      googleOAuth.verifyState.mockImplementation(() => {
        throw new Error('');
      });

      const url = await fallbackService.handleGoogleCallback(
        'code-1',
        'bad-state',
        undefined,
      );

      expect(url).toBe(
        'http://localhost:5173/integration/email?connected=error&reason=connection_failed',
      );
    });

    it('creates first connection as active and redirects with success', async () => {
      repository.findAllForOrg.mockResolvedValue([]);

      const url = await service.handleGoogleCallback(
        'auth-code',
        'signed-state',
        undefined,
      );

      expect(encryption.encrypt).toHaveBeenCalledWith('raw-refresh');
      expect(repository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: EmailProvider.GMAIL,
          email: 'hr@acme.com',
          refresh_token_encrypted: 'enc:raw-refresh',
          is_active: true,
          status: Status.ACTIVE,
          organization_id: 'org-1',
          enterprise_id: 'ent-1',
          connected_by: 'user-1',
        }),
      );
      expect(url).toBe(
        'https://app.brello.io/integration/email?connected=success&email=hr%40acme.com',
      );
    });

    it('creates subsequent connection as inactive when another integration exists', async () => {
      repository.findAllForOrg.mockResolvedValue([makeIntegration()]);

      await service.handleGoogleCallback(
        'auth-code',
        'signed-state',
        undefined,
      );

      expect(repository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          is_active: false,
        }),
      );
    });

    it('refreshes existing connection in place when same email reconnects', async () => {
      const existing = makeIntegration({ id: 'int-existing' });
      repository.findByEmailForOrg.mockResolvedValue(existing);

      const url = await service.handleGoogleCallback(
        'auth-code',
        'signed-state',
        undefined,
      );

      expect(repository.create).not.toHaveBeenCalled();
      expect(repository.update).toHaveBeenCalledWith(
        'int-existing',
        expect.objectContaining({
          refresh_token_encrypted: 'enc:raw-refresh',
          display_name: 'Acme HR',
          google_sub: 'sub-123',
          scope: 'gmail.send',
          modified_by: 'user-1',
          modified_at: expect.any(Date),
        }),
      );
      expect(url).toBe(
        'https://app.brello.io/integration/email?connected=success&email=hr%40acme.com',
      );
    });
  });

  describe('activate', () => {
    it('throws NotFoundException when integration does not belong to org', async () => {
      await expect(service.activate('missing', user)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('deactivates other org integrations and activates target', async () => {
      repository.findByIdForOrg.mockResolvedValue(
        makeIntegration({ is_active: false }),
      );

      const result = await service.activate('int-1', user);

      expect(repository.deactivateAllForOrg).toHaveBeenCalledWith('org-1');
      expect(repository.update).toHaveBeenCalledWith('int-1', {
        is_active: true,
        modified_by: 'user-1',
        modified_at: expect.any(Date),
      });
      expect(result.is_active).toBe(true);
    });
  });

  describe('deactivate', () => {
    it('throws NotFoundException when integration is missing', async () => {
      await expect(service.deactivate('missing', user)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('deactivates target integration and returns DTO', async () => {
      repository.findByIdForOrg.mockResolvedValue(
        makeIntegration({ is_active: true }),
      );

      const result = await service.deactivate('int-1', user);

      expect(repository.update).toHaveBeenCalledWith('int-1', {
        is_active: false,
        modified_by: 'user-1',
        modified_at: expect.any(Date),
      });
      expect(result.is_active).toBe(false);
    });
  });

  describe('disconnect', () => {
    it('throws NotFoundException when integration is missing', async () => {
      await expect(service.disconnect('missing', user)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('revokes Google token and soft-deletes integration', async () => {
      repository.findByIdForOrg.mockResolvedValue(
        makeIntegration({ refresh_token_encrypted: 'enc:secret-token' }),
      );

      await service.disconnect('int-1', user);

      expect(encryption.decrypt).toHaveBeenCalledWith('enc:secret-token');
      expect(googleOAuth.revokeToken).toHaveBeenCalledWith('secret-token');
      expect(repository.update).toHaveBeenCalledWith('int-1', {
        status: Status.DELETED,
        is_active: false,
        deleted_by: 'user-1',
        deleted_at: expect.any(Date),
      });
    });

    it('still soft-deletes locally when token revocation fails', async () => {
      repository.findByIdForOrg.mockResolvedValue(makeIntegration());
      googleOAuth.revokeToken.mockRejectedValue(
        new Error('Google unavailable'),
      );

      await expect(service.disconnect('int-1', user)).resolves.toBeUndefined();

      expect(repository.update).toHaveBeenCalledWith(
        'int-1',
        expect.objectContaining({
          status: Status.DELETED,
          is_active: false,
          deleted_by: 'user-1',
        }),
      );
    });
  });

  describe('sendTest', () => {
    it('throws NotFoundException when integration is missing', async () => {
      await expect(
        service.sendTest('missing', { to: 'a@b.com' }, user),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('sends test email to dto.to when specified', async () => {
      const integration = makeIntegration({ email: 'hr@acme.com' });
      repository.findByIdForOrg.mockResolvedValue(integration);

      const result = await service.sendTest(
        'int-1',
        { to: 'qa@acme.com' },
        user,
      );

      expect(gmailSender.sendViaIntegration).toHaveBeenCalledWith(
        integration,
        expect.objectContaining({
          to: 'qa@acme.com',
          subject: 'Brello — test email',
          html: expect.stringContaining('hr@acme.com'),
        }),
      );
      expect(result).toEqual({ sent: true, to: 'qa@acme.com' });
    });

    it('defaults recipient to integration email when dto.to is omitted', async () => {
      const integration = makeIntegration({ email: 'hr@acme.com' });
      repository.findByIdForOrg.mockResolvedValue(integration);

      const result = await service.sendTest('int-1', {}, user);

      expect(gmailSender.sendViaIntegration).toHaveBeenCalledWith(
        integration,
        expect.objectContaining({ to: 'hr@acme.com' }),
      );
      expect(result).toEqual({ sent: true, to: 'hr@acme.com' });
    });
  });
});
