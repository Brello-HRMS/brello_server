import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from '../user/entities/user.entity';
import { WorkProject } from './entities/work-project.entity';
import { WorkWorkflowStatus } from './entities/work-workflow-status.entity';
import { WorkCustomFieldDefinition } from './entities/work-custom-field.entity';
import { WorkTask } from './entities/work-task.entity';
import { WorkTaskActivity } from './entities/work-task-activity.entity';
import { WorkTaskComment } from './entities/work-task-comment.entity';
import { WorkSprint } from './entities/work-sprint.entity';
import { WorkTaskLink } from './entities/work-task-link.entity';
import { WorkAutomationRule } from './entities/work-automation-rule.entity';
import { WorkSpacePage } from './entities/work-space-page.entity';
import { WorkTimeLog } from './entities/work-time-log.entity';
import { WorkSavedFilter } from './entities/work-saved-filter.entity';
import { WorkTaskAttachment } from './entities/work-task-attachment.entity';
import { WorkService } from './services/work.service';
import { WorkExtrasService } from './services/work-extras.service';
import { WorkController } from './controllers/work.controller';
import { WorkInboundController } from './controllers/work-inbound.controller';
import { RbacModule } from '../rbac/rbac.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      User,
      WorkProject,
      WorkWorkflowStatus,
      WorkCustomFieldDefinition,
      WorkTask,
      WorkTaskActivity,
      WorkTaskComment,
      WorkSprint,
      WorkTaskLink,
      WorkAutomationRule,
      WorkSpacePage,
      WorkTimeLog,
      WorkSavedFilter,
      WorkTaskAttachment,
    ]),
    RbacModule, // provides PermissionResolverService for AccessGuard
  ],
  controllers: [WorkController, WorkInboundController],
  providers: [WorkService, WorkExtrasService],
  exports: [WorkService, WorkExtrasService],
})
export class WorkModule {}
