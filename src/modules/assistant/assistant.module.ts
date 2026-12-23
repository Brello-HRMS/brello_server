import { Module } from '@nestjs/common';
import { AssistantController } from './controllers/assistant.controller';
import { AssistantService } from './services/assistant.service';
import { AssistantToolsService } from './services/assistant-tools.service';
import { LeaveBalanceModule } from '../leave-balance/leave-balance.module';
import { LeaveRequestModule } from '../leave-request/leave-request.module';
import { AttendanceModule } from '../attendance/attendance.module';
import { HolidayModule } from '../holiday/holiday.module';
import { PayrollModule } from '../payroll/payroll.module';
import { CompanyPolicyModule } from '../company-policy/company-policy.module';
import { ReimbursementModule } from '../reimbursement/reimbursement.module';
import { IssuedLettersModule } from '../letter-management/issued-letters/issued-letters.module';
import { FeedbackModule } from '../feedback/feedback.module';
import { RbacModule } from '../rbac/rbac.module';
import { RedisModule } from '../../common/redis/redis.module';
import { WorkModule } from '../work/work.module';

@Module({
  imports: [
    LeaveBalanceModule,
    LeaveRequestModule,
    AttendanceModule,
    HolidayModule,
    PayrollModule,
    CompanyPolicyModule,
    ReimbursementModule,
    IssuedLettersModule,
    FeedbackModule,
    RbacModule,
    RedisModule,
    WorkModule,
  ],
  controllers: [AssistantController],
  providers: [AssistantService, AssistantToolsService],
})
export class AssistantModule {}
