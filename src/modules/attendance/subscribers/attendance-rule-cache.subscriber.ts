import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { CacheInvalidationSubscriber } from '../../../common/cache/cache-invalidation.subscriber';
import { AttendanceRule } from '../entities/attendance-rule.entity';
import { GeoFence } from '../entities/geo-fence.entity';
import { RuleAssignment } from '../entities/rule-assignment.entity';
import { Shift } from '../entities/shift.entity';
import { WeeklyOff } from '../entities/weekly-off.entity';
import { ATTENDANCE_RULE_CACHE_NAME } from '../services/attendance-rule-resolver.service';

/**
 * Clears the cached rule/shift/geo-fence resolutions (here and on other
 * server processes) whenever an attendance rule, shift, rule assignment or
 * geo-fence is written through TypeORM.
 */
@Injectable()
export class AttendanceRuleCacheSubscriber extends CacheInvalidationSubscriber {
  constructor(@InjectDataSource() dataSource: DataSource) {
    super(
      dataSource,
      new Set<unknown>([
        AttendanceRule,
        Shift,
        RuleAssignment,
        GeoFence,
        WeeklyOff,
      ]),
      [ATTENDANCE_RULE_CACHE_NAME],
    );
  }
}
