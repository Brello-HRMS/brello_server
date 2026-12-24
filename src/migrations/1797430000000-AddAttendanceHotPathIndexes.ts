import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Indexes for lookups made on every attendance screen and the employee
 * dashboard (found in the 1000-user load test, where attendance was the
 * slowest module):
 * - the employee's open session (GET /attendance/me/today, check-in/out);
 * - the geo-fence of a rule;
 * - an employee's records by date (today, week, history), and rule
 *   assignments by target — created only when the table has no index on
 *   those columns yet, since older databases may have one under a generated
 *   name;
 * - upcoming holidays per organisation (dashboard stats).
 */
export class AddAttendanceHotPathIndexes1797430000000 implements MigrationInterface {
  name = 'AddAttendanceHotPathIndexes1797430000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_attendance_sessions_open_employee"
        ON "attendance_sessions" ("organization_id", "employee_id")
        WHERE "check_out_at" IS NULL;
      CREATE INDEX IF NOT EXISTS "IDX_geo_fences_rule"
        ON "geo_fences" ("rule_id") WHERE "is_deleted" = false;
      CREATE INDEX IF NOT EXISTS "IDX_holidays_org_date"
        ON "holidays" ("organization_id", "date") WHERE "is_deleted" = false;
    `);

    await this.ensureIndex(
      queryRunner,
      'attendance_records',
      'organization_id, employee_id, date',
      `CREATE INDEX IF NOT EXISTS "IDX_attendance_records_org_employee_date"
         ON "attendance_records" ("organization_id", "employee_id", "date")`,
    );
    await this.ensureIndex(
      queryRunner,
      'rule_assignments',
      'organization_id, assignment_type, target_id',
      `CREATE INDEX IF NOT EXISTS "IDX_rule_assignments_target"
         ON "rule_assignments" ("organization_id", "assignment_type", "target_id")
         WHERE "is_deleted" = false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS "IDX_rule_assignments_target";
      DROP INDEX IF EXISTS "IDX_attendance_records_org_employee_date";
      DROP INDEX IF EXISTS "IDX_holidays_org_date";
      DROP INDEX IF EXISTS "IDX_geo_fences_rule";
      DROP INDEX IF EXISTS "IDX_attendance_sessions_open_employee";
    `);
  }

  /** Runs createSql unless an index on the table already starts with columns. */
  private async ensureIndex(
    queryRunner: QueryRunner,
    table: string,
    columns: string,
    createSql: string,
  ): Promise<void> {
    const leading = columns
      .split(',')
      .map((c) => c.trim())
      .join('", "');
    const rows = (await queryRunner.query(
      `SELECT indexdef FROM pg_indexes
        WHERE schemaname = current_schema() AND tablename = $1`,
      [table],
    )) as Array<{ indexdef: string }>;
    const plain = columns.replace(/\s+/g, '');
    const exists = rows.some((r) => {
      const def = r.indexdef.replace(/\s+/g, '');
      return (
        def.includes(`("${leading.replace(/\s+/g, '')}"`) ||
        def.includes(`(${plain}`)
      );
    });
    if (!exists) await queryRunner.query(createSql);
  }
}
