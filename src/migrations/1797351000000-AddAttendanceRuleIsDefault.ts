import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Org-default attendance policy. An employee with no employee- or
 * department-level assignment falls back to the org's default rule, so new
 * employees are covered without any setup. At most one default per org.
 * Existing orgs are backfilled by src/seeds/backfill-default-attendance-policy.ts.
 */
export class AddAttendanceRuleIsDefault1797351000000 implements MigrationInterface {
  name = 'AddAttendanceRuleIsDefault1797351000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "attendance_rules"
        ADD COLUMN IF NOT EXISTS "is_default" boolean NOT NULL DEFAULT false;

      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_attendance_rules_org_default"
        ON "attendance_rules" ("organization_id")
        WHERE "is_default" = true AND "is_deleted" = false;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS "IDX_attendance_rules_org_default";
      ALTER TABLE "attendance_rules" DROP COLUMN IF EXISTS "is_default";
    `);
  }
}
