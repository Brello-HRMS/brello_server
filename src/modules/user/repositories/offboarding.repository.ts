import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EmployeeOffboarding } from '../entities/offboarding.entity';
import { EmployeeStatus } from '../enums/user.enum';
import { Status } from '../../../common/enums';

@Injectable()
export class EmployeeOffboardingRepository {
  constructor(
    @InjectRepository(EmployeeOffboarding)
    private readonly repository: Repository<EmployeeOffboarding>,
  ) {}

  async save(data: Partial<EmployeeOffboarding>): Promise<EmployeeOffboarding> {
    return this.repository.save(this.repository.create(data));
  }

  async update(id: string, data: Partial<EmployeeOffboarding>): Promise<void> {
    await this.repository.update(id, data);
  }

  async find(options: any): Promise<EmployeeOffboarding[]> {
    return this.repository.find(options);
  }

  /**
   * Offboardings due on or before `day` whose employee is still in the
   * OFFBOARDING state — the only rows the daily cron has to act on.
   */
  async findDueForDeactivation(
    day: Date,
  ): Promise<{ user_id: string; profile_id: string }[]> {
    return this.repository
      .createQueryBuilder('o')
      .innerJoin('users', 'u', 'u.id = o.user_id')
      .innerJoin('user_profile', 'p', 'p.id = u.user_profile_id')
      .select('o.user_id', 'user_id')
      .addSelect('p.id', 'profile_id')
      .where('o.last_working_day <= :day', { day })
      .andWhere('o.is_cancelled = false')
      .andWhere('p.status != :deleted', { deleted: Status.DELETED })
      .andWhere('p.employee_status = :offboarding', {
        offboarding: EmployeeStatus.OFFBOARDING,
      })
      .distinct(true)
      .getRawMany<{ user_id: string; profile_id: string }>();
  }

  async findByUserId(userId: string): Promise<EmployeeOffboarding | null> {
    return this.repository.findOne({
      where: { user_id: userId, is_cancelled: false },
    });
  }
}
