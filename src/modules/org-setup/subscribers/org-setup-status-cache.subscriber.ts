import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { CacheInvalidationSubscriber } from '../../../common/cache/cache-invalidation.subscriber';
import { Department } from '../../departments/entities/department.entity';
import { Designation } from '../../designations/entities/designation.entity';
import { CompanyPolicy } from '../../company-policy/entities/company-policy.entity';
import { PayrollComponent } from '../../payroll/entities/payroll-component.entity';
import { SalaryTemplate } from '../../payroll/entities/salary-template.entity';
import { User } from '../../user/entities/user.entity';
import { LeaveConfig } from '../../leave-config/entities/leave-config.entity';
import { AttendanceRule } from '../../attendance/entities/attendance-rule.entity';
import { ORG_SETUP_STATUS_CACHE_NAME } from '../org-setup.service';

/** Clears cached setup status when a table it counts is written. */
@Injectable()
export class OrgSetupStatusCacheSubscriber extends CacheInvalidationSubscriber {
  constructor(@InjectDataSource() dataSource: DataSource) {
    super(
      dataSource,
      new Set<unknown>([
        Department,
        Designation,
        CompanyPolicy,
        PayrollComponent,
        SalaryTemplate,
        User,
        LeaveConfig,
        AttendanceRule,
      ]),
      [ORG_SETUP_STATUS_CACHE_NAME],
    );
  }
}
