import type { EntityManager } from 'typeorm';
import { NumberingService } from './numbering.service';
import type { LetterSettingsRepository } from '../../settings/repositories/letter-settings.repository';
import { LetterSettings } from '../../settings/entities/letter-settings.entity';
import { Status } from '../../../../common/enums';
import type { LoggedInUser } from '../../../auth/interfaces/logged-in-user.interface';

const user: LoggedInUser = {
  userId: 'user-1',
  enterpriseId: 'ent-1',
  organizationId: 'org-1',
  appId: 'app-1',
  isPlatformAdmin: false,
};

describe('NumberingService', () => {
  let settingsRepository: {
    lockByOrganizationId: jest.Mock;
    createWithManager: jest.Mock;
  };
  let manager: { update: jest.Mock };
  let service: NumberingService;
  const currentYear = new Date().getFullYear();

  beforeEach(() => {
    settingsRepository = {
      lockByOrganizationId: jest.fn(),
      createWithManager: jest.fn((data: Record<string, unknown>) =>
        Promise.resolve({ id: 'set-1', ...data }),
      ),
    };
    manager = {
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    service = new NumberingService(
      settingsRepository as unknown as LetterSettingsRepository,
    );
  });

  it('initializes default BRLO settings starting at sequence 1 when none exist', async () => {
    settingsRepository.lockByOrganizationId.mockResolvedValueOnce(null);

    const num = await service.reserveNumber(
      user,
      manager as unknown as EntityManager,
    );

    expect(settingsRepository.lockByOrganizationId).toHaveBeenCalledWith(
      'org-1',
      manager,
    );
    expect(settingsRepository.createWithManager).toHaveBeenCalledWith(
      {
        organization_id: 'org-1',
        enterprise_id: 'ent-1',
        modified_by: 'user-1',
        letter_prefix: 'BRLO',
        current_year: currentYear,
        last_sequence: 1,
        date_format: 'DD MMM YYYY',
        status: Status.ACTIVE,
      },
      manager,
    );
    expect(manager.update).not.toHaveBeenCalled();
    expect(num).toBe(`BRLO-${currentYear}-000001`);
  });

  it('increments sequence for the same year and zero-pads to 6 digits', async () => {
    settingsRepository.lockByOrganizationId.mockResolvedValueOnce({
      id: 'set-1',
      letter_prefix: 'ACME',
      current_year: currentYear,
      last_sequence: 41,
    });

    const num = await service.reserveNumber(
      user,
      manager as unknown as EntityManager,
    );

    expect(manager.update).toHaveBeenCalledWith(LetterSettings, 'set-1', {
      current_year: currentYear,
      last_sequence: 42,
      modified_by: 'user-1',
    });
    expect(num).toBe(`ACME-${currentYear}-000042`);
  });

  it('resets sequence to 1 when the year has rolled over', async () => {
    settingsRepository.lockByOrganizationId.mockResolvedValueOnce({
      id: 'set-1',
      letter_prefix: 'ACME',
      current_year: currentYear - 1,
      last_sequence: 999,
    });

    const num = await service.reserveNumber(
      user,
      manager as unknown as EntityManager,
    );

    expect(manager.update).toHaveBeenCalledWith(LetterSettings, 'set-1', {
      current_year: currentYear,
      last_sequence: 1,
      modified_by: 'user-1',
    });
    expect(num).toBe(`ACME-${currentYear}-000001`);
  });

  it('preserves numbers exceeding 6 digits without truncation', async () => {
    settingsRepository.lockByOrganizationId.mockResolvedValueOnce({
      id: 'set-1',
      letter_prefix: 'BRLO',
      current_year: currentYear,
      last_sequence: 999999,
    });

    const num = await service.reserveNumber(
      user,
      manager as unknown as EntityManager,
    );
    expect(num).toBe(`BRLO-${currentYear}-1000000`);
  });
});
