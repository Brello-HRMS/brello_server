import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { UserProfileRepository } from '../repositories/user-profile.repository';
import { UserRepository } from '../repositories/user.repository';
import { EmployeeOffboardingRepository } from '../repositories/offboarding.repository';
import { EmployeeStatus } from '../enums/user.enum';
import { Status } from '../../../common/enums';
import { RunOnce } from '../../../common/cron/run-once.decorator';

@Injectable()
export class OffboardingCronService {
  private readonly logger = new Logger(OffboardingCronService.name);

  constructor(
    private readonly profileRepository: UserProfileRepository,
    private readonly userRepository: UserRepository,
    private readonly offboardingRepository: EmployeeOffboardingRepository,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  @RunOnce('OffboardingCronService.handleOffboarding')
  async handleOffboarding() {
    this.logger.log('Running daily offboarding system automation...');

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Only records whose employee is still OFFBOARDING (filtered in SQL).
    const due = await this.offboardingRepository.findDueForDeactivation(today);

    let processed = 0;
    for (const record of due) {
      this.logger.log(`Offboarding employee: ${record.user_id}`);

      await this.profileRepository.update(record.profile_id, {
        employee_status: EmployeeStatus.INACTIVE,
        status: Status.INACTIVE,
      });

      // The account's actual login gate is User.status, not the profile's
      // employee_status — without this, an offboarded employee keeps full
      // login access indefinitely.
      await this.userRepository.update(record.user_id, {
        status: Status.INACTIVE,
      });

      processed++;
    }

    this.logger.log(`Processed ${processed} offboarding records.`);
  }
}
