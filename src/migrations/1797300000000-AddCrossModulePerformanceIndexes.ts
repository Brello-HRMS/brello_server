import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Indexes for hot lookups outside WORK: notification feed + unread count,
 * employee lists by org/department/manager, project team membership and
 * open attendance sessions (auto-checkout scans).
 */
export class AddCrossModulePerformanceIndexes1797300000000 implements MigrationInterface {
  name = 'AddCrossModulePerformanceIndexes1797300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_notifications_user_feed"
        ON "notifications" ("user_id", "type", "status", "created_at");
      CREATE INDEX IF NOT EXISTS "IDX_notifications_user_unread"
        ON "notifications" ("user_id") WHERE "is_read" = false;
      CREATE INDEX IF NOT EXISTS "IDX_users_org_status"
        ON "users" ("organization_id", "status");
      CREATE INDEX IF NOT EXISTS "IDX_users_department"
        ON "users" ("department_id");
      CREATE INDEX IF NOT EXISTS "IDX_users_reports_to"
        ON "users" ("reports_to_id");
      CREATE INDEX IF NOT EXISTS "IDX_project_team_user"
        ON "project_team_mappings" ("user_id");
      CREATE INDEX IF NOT EXISTS "IDX_project_team_project"
        ON "project_team_mappings" ("project_id");
      CREATE INDEX IF NOT EXISTS "IDX_attendance_sessions_open"
        ON "attendance_sessions" ("check_in_at") WHERE "check_out_at" IS NULL;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS "IDX_attendance_sessions_open";
      DROP INDEX IF EXISTS "IDX_project_team_project";
      DROP INDEX IF EXISTS "IDX_project_team_user";
      DROP INDEX IF EXISTS "IDX_users_reports_to";
      DROP INDEX IF EXISTS "IDX_users_department";
      DROP INDEX IF EXISTS "IDX_users_org_status";
      DROP INDEX IF EXISTS "IDX_notifications_user_unread";
      DROP INDEX IF EXISTS "IDX_notifications_user_feed";
    `);
  }
}
