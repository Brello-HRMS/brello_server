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
import { WorkSprintSnapshot } from './entities/work-sprint-snapshot.entity';
import { WorkTaskTemplate } from './entities/work-task-template.entity';
import { WorkUserPreference } from './entities/work-user-preference.entity';
import { WorkService } from './services/work.service';
import { WorkExtrasService } from './services/work-extras.service';
import { WorkNotificationService } from './services/work-notification.service';
import { WorkDueReminderService } from './services/work-due-reminder.service';
import { WorkBurndownService } from './services/work-burndown.service';
import { WorkRecurrenceService } from './services/work-recurrence.service';
import { WorkTemplatesService } from './services/work-templates.service';
import { WorkCustomizationService } from './services/work-customization.service';
import { WorkController } from './controllers/work.controller';
import { WorkInboundController } from './controllers/work-inbound.controller';
import { RbacModule } from '../rbac/rbac.module';
import { NotificationModule } from '../notification/notification.module';
import { TimesheetModule } from '../timesheet/timesheet.module';
import { Project } from '../project/entities/project.entity';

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
      WorkSprintSnapshot,
      WorkTaskTemplate,
      WorkUserPreference,
      Project, // read only: client projects a board can feed timesheets into
    ]),
    RbacModule, // provides PermissionResolverService for AccessGuard
    NotificationModule, // assignment, mention and status-change notifications
    TimesheetModule, // logged time becomes draft timesheet entries
  ],
  controllers: [WorkController, WorkInboundController],
  providers: [
    WorkService,
    WorkExtrasService,
    WorkNotificationService,
    WorkBurndownService,
    WorkRecurrenceService,
    WorkDueReminderService,
    WorkTemplatesService,
    WorkCustomizationService,
  ],
  exports: [WorkService, WorkExtrasService],
})
export class WorkModule {}
