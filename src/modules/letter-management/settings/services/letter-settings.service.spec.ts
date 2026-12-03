import { LetterSettingsService } from './letter-settings.service';
import type { LetterSettingsRepository } from '../repositories/letter-settings.repository';
import type { AuditContextService } from '../../../audit/services/audit-context.service';
import type { LoggedInUser } from '../../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'user-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('LetterSettingsService', () => {
  let settingsRepository: {
    findOrCreateForOrg: jest.Mock;
    update: jest.Mock;
  };
  let auditContext: { setPreValue: jest.Mock };
  let service: LetterSettingsService;

  const baseSettings = {
    id: 'set-1',
    organization_id: 'org-1',
    enterprise_id: 'ent-1',
    letter_prefix: 'BRLO',
    current_year: 2026,
    last_sequence: 5,
    date_format: 'DD MMM YYYY',
    modified_by: 'user-1',
  };

  beforeEach(() => {
    settingsRepository = {
      findOrCreateForOrg: jest.fn().mockResolvedValue({ ...baseSettings }),
      update: jest.fn((_orgId: string, data: Record<string, unknown>) =>
        Promise.resolve({ ...baseSettings, ...data }),
      ),
    };
    auditContext = {
      setPreValue: jest.fn(),
    };

    service = new LetterSettingsService(
      settingsRepository as unknown as LetterSettingsRepository,
      auditContext as unknown as AuditContextService,
    );
  });

  it('fetches or lazily creates settings for the user organization', async () => {
    const settings = await service.get(user);

    expect(settingsRepository.findOrCreateForOrg).toHaveBeenCalledWith(
      'org-1',
      {
        enterpriseId: 'ent-1',
        userId: 'user-1',
      },
    );
    expect(settings).toEqual(baseSettings);
  });

  it('sets audit pre-value and updates organization letter settings', async () => {
    const updated = await service.update(user, {
      letter_prefix: 'ACME',
      date_format: 'DD MMM YYYY',
    });

    expect(settingsRepository.findOrCreateForOrg).toHaveBeenCalledWith(
      'org-1',
      {
        enterpriseId: 'ent-1',
        userId: 'user-1',
      },
    );
    expect(auditContext.setPreValue).toHaveBeenCalledWith(baseSettings);
    expect(settingsRepository.update).toHaveBeenCalledWith('org-1', {
      letter_prefix: 'ACME',
      date_format: 'DD MMM YYYY',
      modified_by: 'user-1',
    });
    expect(updated.letter_prefix).toBe('ACME');
  });

  it('falls back to existing settings when repository update returns null', async () => {
    settingsRepository.update.mockResolvedValueOnce(null);

    const result = await service.update(user, { letter_prefix: 'ACME' });

    expect(result).toEqual(baseSettings);
  });
});
