import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Attendance corrections for any past day (not only auto-checkout disputes).
 * A request now carries a type, the day it is for, and requested check-in
 * and/or check-out. Absent days may have no record yet, so record/session ids
 * and the auto-checkout snapshot become nullable. Existing rows are
 * AUTO_CHECKOUT requests; their day is backfilled from the record.
 */
export class AttendanceDayCorrections1797350000000 implements MigrationInterface {
  name = 'AttendanceDayCorrections1797350000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "attendance_correction_requests"
        ADD COLUMN IF NOT EXISTS "correction_type" varchar(30) NOT NULL DEFAULT 'AUTO_CHECKOUT',
        ADD COLUMN IF NOT EXISTS "attendance_date" date,
        ADD COLUMN IF NOT EXISTS "requested_check_in_at" timestamptz,
        ADD COLUMN IF NOT EXISTS "original_check_in_at" timestamptz,
        ADD COLUMN IF NOT EXISTS "original_check_out_at" timestamptz,
        ADD COLUMN IF NOT EXISTS "original_status" varchar(30);

      ALTER TABLE "attendance_correction_requests"
        ALTER COLUMN "attendance_record_id" DROP NOT NULL,
        ALTER COLUMN "attendance_session_id" DROP NOT NULL,
        ALTER COLUMN "requested_check_out_at" DROP NOT NULL,
        ALTER COLUMN "auto_checkout_at" DROP NOT NULL,
        ALTER COLUMN "auto_worked_minutes" SET DEFAULT 0;

      UPDATE "attendance_correction_requests" cr
         SET "attendance_date" = r."date"
        FROM "attendance_records" r
       WHERE r."id" = cr."attendance_record_id"
         AND cr."attendance_date" IS NULL;

      CREATE INDEX IF NOT EXISTS "IDX_attendance_corrections_employee_date"
        ON "attendance_correction_requests" ("organization_id", "employee_id", "attendance_date");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Day-fix rows cannot satisfy the old NOT NULL columns; drop them first.
    await queryRunner.query(`
      DROP INDEX IF EXISTS "IDX_attendance_corrections_employee_date";
      DELETE FROM "attendance_correction_requests"
       WHERE "correction_type" <> 'AUTO_CHECKOUT'
          OR "attendance_session_id" IS NULL
          OR "attendance_record_id" IS NULL;
      ALTER TABLE "attendance_correction_requests"
        DROP COLUMN IF EXISTS "original_status",
        DROP COLUMN IF EXISTS "original_check_out_at",
        DROP COLUMN IF EXISTS "original_check_in_at",
        DROP COLUMN IF EXISTS "requested_check_in_at",
        DROP COLUMN IF EXISTS "attendance_date",
        DROP COLUMN IF EXISTS "correction_type";
    `);
  }
}
