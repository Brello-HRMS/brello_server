import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { databaseConfigFactory } from './config/database.config';
import { EnterpriseModule } from './modules/enterprise/enterprise.module';
import { OrganizationModule } from './modules/organization/organization.module';
import { UserModule } from './modules/user/user.module';
import { AuthModule } from './modules/auth/auth.module';
import { DepartmentModule } from './modules/departments/department.module';
import { RbacModule } from './modules/rbac/rbac.module';
import { PlanModule } from './modules/plan/plan.module';
import { NotificationModule } from './modules/notification/notification.module';
import { AppManagementModule } from './modules/app/app-management.module';
import { AppModuleModule } from './modules/app-module/app-module.module';
import { PropertiesModule } from './core/properties/properties.module';
import { IndustryTypeModule } from './modules/industry-type/industry-type.module';
import { DocumentModule } from './modules/document/document.module';
import { LeadModule } from './modules/lead/lead.module';
import { RoleModule } from './modules/role/role.module';
import { ClientModule } from './modules/client/client.module';
import { ProjectModule } from './modules/project/project.module';
import { CompanyPolicyModule } from './modules/company-policy/company-policy.module';
import { DesignationModule } from './modules/designations/designation.module';
import { HolidayModule } from './modules/holiday/holiday.module';
import { AttendanceModule } from './modules/attendance/attendance.module';
import { PayrollModule } from './modules/payroll/payroll.module';
import { LeaveConfigModule } from './modules/leave-config/leave-config.module';
import { LeaveBalanceModule } from './modules/leave-balance/leave-balance.module';
import { LeaveRequestModule } from './modules/leave-request/leave-request.module';
import { ReimbursementModule } from './modules/reimbursement/reimbursement.module';
import { AnnouncementModule } from './modules/announcement/announcement.module';
import { GlobalSearchModule } from './modules/global-search/global-search.module';
import { OrgSetupModule } from './modules/org-setup/org-setup.module';
import { BillingModule } from './modules/billing/billing.module';
import { PlatformModule } from './modules/platform/platform.module';
import { LetterManagementModule } from './modules/letter-management/letter-management.module';
import { OfferManagementModule } from './modules/offer-management/offer-management.module';
import { TimesheetModule } from './modules/timesheet/timesheet.module';
import { FeedbackModule } from './modules/feedback/feedback.module';
import { AuditCoreModule } from './modules/audit/audit.module';
import { EmailIntegrationModule } from './modules/email-integration/email-integration.module';
import { AssistantModule } from './modules/assistant/assistant.module';
import { WorkModule } from './modules/work/work.module';
import { ScheduleModule } from '@nestjs/schedule';

import { APP_INTERCEPTOR } from '@nestjs/core';
import { LoggedInUserInterceptor } from './common/interceptors/logged-in-user.interceptor';
import { ThrottlerModule } from '@nestjs/throttler';
import { RedisModule } from './common/redis/redis.module';
import { RedisService } from './common/redis/redis.service';
import { RedisThrottlerStorage } from './common/redis/redis-throttler.storage';
import { CacheBusModule } from './common/cache/cache-bus.module';

import { HealthModule } from './modules/health/health.module';

@Module({
  imports: [
    // Load YAML properties first (makes ConfigService available globally)
    PropertiesModule,

    // GET /health for load balancers, Docker and uptime monitors
    HealthModule,

    // TypeORM uses ConfigService to read db.postgres.* from YAML
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: databaseConfigFactory,
    }),
    ScheduleModule.forRoot(),
    // Rate limits are counted in Redis so they hold across server processes
    // (WEB_CONCURRENCY workers); in-memory fallback when Redis is down.
    ThrottlerModule.forRootAsync({
      imports: [RedisModule],
      inject: [RedisService],
      useFactory: (redis: RedisService) => ({
        throttlers: [{ ttl: 60000, limit: 10 }],
        storage: new RedisThrottlerStorage(redis),
      }),
    }),
    // Clears in-memory caches (permissions, apps, attendance rules) on every
    // server process when the data behind them changes.
    CacheBusModule,

    // Feature modules — loaded in dependency order
    // (EnterpriseModule first because OrganizationModule depends on it)
    EnterpriseModule,
    OrganizationModule,
    UserModule,
    AuthModule,
    DepartmentModule,
    DocumentModule,
    IndustryTypeModule,
    // New RBAC + multi-app modules
    AppManagementModule,
    PlanModule,
    AppModuleModule,
    RbacModule,
    NotificationModule,
    LeadModule,
    RoleModule,
    ClientModule,
    ProjectModule,
    CompanyPolicyModule,
    DesignationModule,
    HolidayModule,
    AttendanceModule,
    PayrollModule,
    LeaveConfigModule,
    LeaveBalanceModule,
    LeaveRequestModule,
    ReimbursementModule,
    AnnouncementModule,
    GlobalSearchModule,
    OrgSetupModule,
    BillingModule,
    PlatformModule,
    LetterManagementModule,
    OfferManagementModule,
    TimesheetModule,
    FeedbackModule,
    AuditCoreModule,
    EmailIntegrationModule,
    AssistantModule,
    WorkModule,
  ],
  providers: [
    {
      provide: APP_INTERCEPTOR,
      useClass: LoggedInUserInterceptor,
    },
  ],
})
export class AppModule {}
