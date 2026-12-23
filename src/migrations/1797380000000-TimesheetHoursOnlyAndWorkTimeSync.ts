import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 1. Hours-only timesheet entries: start_time / end_time become nullable;
 *    worked_minutes keeps the duration. Existing rows are untouched.
 * 2. WORK time logs feed timesheets: a WORK project can be linked to a client
 *    project, and each time log remembers the timesheet entry it created so
 *    the sync stays idempotent and deleting the log can remove its draft.
 *
 * Every statement is safe to run twice.
 */
export class TimesheetHoursOnlyAndWorkTimeSync1797380000000 implements MigrationInterface {
  name = 'TimesheetHoursOnlyAndWorkTimeSync1797380000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "timesheet_entries"
        ALTER COLUMN "start_time" DROP NOT NULL,
        ALTER COLUMN "end_time" DROP NOT NULL;
    `);

    await queryRunner.query(`
      ALTER TABLE "work_projects"
        ADD COLUMN IF NOT EXISTS "client_project_id" uuid NULL;
    `);
    await queryRunner.query(`
      ALTER TABLE "work_time_logs"
        ADD COLUMN IF NOT EXISTS "timesheet_entry_id" uuid NULL;
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_work_time_logs_timesheet_entry"
        ON "work_time_logs" ("timesheet_entry_id")
        WHERE "timesheet_entry_id" IS NOT NULL;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_work_time_logs_timesheet_entry"`,
    );
    await queryRunner.query(
      `ALTER TABLE "work_time_logs" DROP COLUMN IF EXISTS "timesheet_entry_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "work_projects" DROP COLUMN IF EXISTS "client_project_id"`,
    );
    // Hours-only rows cannot satisfy NOT NULL; give them a midnight span first
    await queryRunner.query(`
      UPDATE "timesheet_entries"
         SET "start_time" = '00:00',
             "end_time" = to_char(make_interval(mins => LEAST("worked_minutes", 1439)), 'HH24:MI')
       WHERE "start_time" IS NULL OR "end_time" IS NULL;
    `);
    await queryRunner.query(`
      ALTER TABLE "timesheet_entries"
        ALTER COLUMN "start_time" SET NOT NULL,
        ALTER COLUMN "end_time" SET NOT NULL;
    `);
  }
}
