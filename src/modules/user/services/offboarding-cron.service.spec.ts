import { OffboardingCronService } from './offboarding-cron.service';
import { EmployeeStatus } from '../enums/user.enum';
import { Status } from '../../../common/enums';

describe('OffboardingCronService', () => {
  let profileRepository: any;
  let userRepository: any;
  let offboardingRepository: any;
  let service: OffboardingCronService;

  const record = { user_id: 'user-1', profile_id: 'profile-1' };

  beforeEach(() => {
    profileRepository = {
      update: jest.fn().mockResolvedValue(undefined),
    };
    userRepository = {
      update: jest.fn().mockResolvedValue(undefined),
    };
    offboardingRepository = {
      findDueForDeactivation: jest.fn().mockResolvedValue([record]),
    };
    service = new OffboardingCronService(
      profileRepository,
      userRepository,
      offboardingRepository,
    );
  });

  it('sets User.status to INACTIVE, not just the profile employee_status', async () => {
    await service.handleOffboarding();

    expect(profileRepository.update).toHaveBeenCalledWith(
      record.profile_id,
      expect.objectContaining({
        employee_status: EmployeeStatus.INACTIVE,
        status: Status.INACTIVE,
      }),
    );
    expect(userRepository.update).toHaveBeenCalledWith(
      record.user_id,
      expect.objectContaining({ status: Status.INACTIVE }),
    );
  });

  it('is idempotent — the due query returns nothing once offboarded', async () => {
    offboardingRepository.findDueForDeactivation.mockResolvedValue([]);

    await service.handleOffboarding();

    expect(profileRepository.update).not.toHaveBeenCalled();
    expect(userRepository.update).not.toHaveBeenCalled();
  });

  it('asks only for records due today or earlier', async () => {
    await service.handleOffboarding();
    const day: Date =
      offboardingRepository.findDueForDeactivation.mock.calls[0][0];
    expect(day.getHours()).toBe(0);
    expect(day.getMinutes()).toBe(0);
  });
});
