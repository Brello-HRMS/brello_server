import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Attendance, leave, holidays and payslips in the Employee app's menu. The
 * pages exist, but v3 has no module rows for them, so the menu never listed them.
 *
 * Plans and roles that already open "My letters" (every employee does) get
 * "view" on the new modules, and nothing more: the pages' endpoints only serve
 * the signed-in user's own records and don't check these codes.
 */
const NEW_MODULES = [
  ['EMP_ATTENDANCE', 'Attendance', 'Clock', '/attendance/me', '7'],
  ['EMP_LEAVE', 'Leave', 'CalendarOff', '/leave/me', '8'],
  ['EMP_HOLIDAY', 'Holidays', 'PartyPopper', '/holiday', '9'],
  ['EMP_PAYSLIP', 'Payslips', 'FileText', '/payslips/me', '10'],
];

/** Most used first: the menu bar moves what doesn't fit under "More" */
const MENU_ORDER = [
  'EMP_ATTENDANCE',
  'EMP_LEAVE',
  'EMP_TIMESHEET',
  'EMP_PAYSLIP',
  'EMP_REIMBURSEMENT',
  'PROJECT_PROJECTS',
  'EMP_COMPANY_STRUCTURE',
  'EMP_LETTERS',
  'EMP_HOLIDAY',
  'ANNOUNCEMENT',
];

const SAME_ACCESS_AS = 'EMP_LETTERS';

export class AddEmployeeSelfServiceMenu1797460000000 implements MigrationInterface {
  name = 'AddEmployeeSelfServiceMenu1797460000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    const codes = NEW_MODULES.map(([code]) => code);

    for (const [code, name, icon, path, wbs] of NEW_MODULES) {
      await queryRunner.query(
        `INSERT INTO "modules" ("app_id", "code", "name", "icon", "path", "wbs_code", "menu_label", "menu_area")
         SELECT a."id", $1, $2, $3, $4, $5, $2, 'main' FROM "app" a WHERE a."name" = 'EMPLOYEE'
         ON CONFLICT ("app_id", "code") DO NOTHING`,
        [code, name, icon, path, wbs],
      );
    }
    for (const [index, code] of MENU_ORDER.entries()) {
      await queryRunner.query(
        `UPDATE "modules" m SET "menu_order" = $2, "menu_area" = 'main'
           FROM "app" a
          WHERE a."id" = m."app_id" AND a."name" = 'EMPLOYEE' AND m."code" = $1`,
        [code, index + 1],
      );
    }

    // The new modules, next to the one whose access they copy
    const pairs = `
      "app" a
      JOIN "modules" src ON src."app_id" = a."id" AND src."code" = '${SAME_ACCESS_AS}'
      JOIN "modules" m ON m."app_id" = a."id" AND m."code" = ANY($1)
      JOIN "actions" ac ON LOWER(ac."name") = 'view' AND ac."status" = 'ACTIVE'`;
    await queryRunner.query(
      `INSERT INTO "plan_module" ("plan_id", "module_id", "enabled", "status")
       SELECT pm."plan_id", m."id", true, 'ACTIVE'
         FROM ${pairs}
         JOIN "plan_module" pm ON pm."module_id" = src."id" AND pm."enabled" AND pm."status" = 'ACTIVE'
        WHERE a."name" = 'EMPLOYEE'
       ON CONFLICT ("plan_id", "module_id") DO NOTHING`,
      [codes],
    );
    await queryRunner.query(
      `INSERT INTO "plan_module_action" ("plan_id", "module_id", "action_id", "enabled", "status")
       SELECT pma."plan_id", m."id", ac."id", true, 'ACTIVE'
         FROM ${pairs}
         JOIN "plan_module_action" pma ON pma."module_id" = src."id" AND pma."action_id" = ac."id"
                                      AND pma."enabled" AND pma."status" = 'ACTIVE'
        WHERE a."name" = 'EMPLOYEE'
       ON CONFLICT ("plan_id", "module_id", "action_id") DO NOTHING`,
      [codes],
    );
    await queryRunner.query(
      `INSERT INTO "module_access" ("role_id", "module_id", "action_id", "access_flag")
       SELECT ma."role_id", m."id", ac."id", true
         FROM ${pairs}
         JOIN "module_access" ma ON ma."module_id" = src."id" AND ma."action_id" = ac."id"
                                AND ma."access_flag"
        WHERE a."name" = 'EMPLOYEE'
       ON CONFLICT ("role_id", "module_id", "action_id") DO NOTHING`,
      [codes],
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const ids = `SELECT m."id" FROM "modules" m JOIN "app" a ON a."id" = m."app_id"
                  WHERE a."name" = 'EMPLOYEE' AND m."code" = ANY($1)`;
    const codes = NEW_MODULES.map(([code]) => code);
    for (const table of [
      'module_access',
      'plan_module_action',
      'plan_module',
    ]) {
      await queryRunner.query(
        `DELETE FROM "${table}" WHERE "module_id" IN (${ids})`,
        [codes],
      );
    }
    await queryRunner.query(`DELETE FROM "modules" WHERE "id" IN (${ids})`, [
      codes,
    ]);
  }
}
