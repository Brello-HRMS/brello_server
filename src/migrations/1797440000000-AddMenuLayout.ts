import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Menu layout, kept apart from the permission tree.
 *
 * modules.parent_id also decides permissions: access to a child gives "view" on
 * its parent, and some parents (ORGANISATION, ATTENDANCE) guard real endpoints.
 * Regrouping the menu by moving parent_id would silently change who can do what,
 * so the menu gets its own columns:
 * - menu_parent_id: the menu group the item sits under (null = top level);
 * - menu_label:     the name shown in the menu (null = module name);
 * - menu_order:     position among its siblings (null = not arranged: the menu
 *                   falls back to parent_id, name and wbs_code);
 * - menu_area:      "main" for the menu bar, "settings" for the settings panel.
 */
type Item = [code: string, label: string];
interface Group {
  code: string;
  label: string;
  area: 'main' | 'settings';
  items: Item[];
}

const ADMIN_MENU: Group[] = [
  { code: 'DASH', label: 'Dashboard', area: 'main', items: [] },
  {
    code: 'EMP',
    label: 'People',
    area: 'main',
    items: [
      ['EMP_DIRECTORY', 'Directory'],
      ['COMPANY_STRUCTURE', 'Company structure'],
      ['ORG_DEPARTMENTS', 'Departments'],
      ['ORG_DESIGNATIONS', 'Designations'],
    ],
  },
  {
    code: 'OFF_MNGT',
    label: 'Hiring',
    area: 'main',
    items: [
      ['OFFER_CANDIDATES', 'Candidates'],
      ['OFFER_APPROVALS', 'Offer approvals'],
      ['OFFER_ANALYTICS', 'Analytics'],
    ],
  },
  {
    code: 'ATTENDANCE',
    label: 'Time & leave',
    area: 'main',
    items: [
      ['ATTENDANCE_DAILY', 'Daily attendance'],
      ['ATTENDANCE_ME', 'My attendance'],
      ['LEAVE_REQUESTS', 'Leave requests'],
      ['LEAVE_BALANCE', 'Leave balances'],
      ['LEAVE_HOLIDAYS', 'Holidays'],
    ],
  },
  {
    code: 'PRL',
    label: 'Payroll',
    area: 'main',
    items: [['PAYROLL_OVERVIEW', 'Employee salaries']],
  },
  {
    code: 'CAP',
    label: 'Projects',
    area: 'main',
    items: [
      ['PROJECT_PROJECTS', 'Projects'],
      ['PROJECT_CLIENTS', 'Clients'],
      ['PROJECT_TIMESHEET', 'Timesheets'],
    ],
  },
  {
    code: 'LETTER_MANAGEMENT',
    label: 'Documents',
    area: 'main',
    items: [
      ['LETTER_ISSUED', 'Issued letters'],
      ['LETTER_TEMPLATES', 'Letter templates'],
      ['ORG_POLICIES', 'Policies'],
    ],
  },
  { code: 'ANNOUNCEMENT', label: 'Announcements', area: 'main', items: [] },
  {
    code: 'ORGANISATION',
    label: 'Company setup',
    area: 'settings',
    items: [
      ['ORG_PROFILE', 'Company profile'],
      ['ATTENDANCE_SETUP', 'Attendance setup'],
      ['LEAVE_SETUP', 'Leave setup'],
      ['ORG_PAYROLL', 'Payroll setup'],
      ['OFFER_SETTINGS', 'Offer setup'],
      ['INTEGRATION_EMAIL', 'Email'],
    ],
  },
  {
    code: 'ACCESS',
    label: 'Access',
    area: 'settings',
    items: [
      ['ACCESS_USERS', 'Users'],
      ['ACCESS_ROLES', 'Roles'],
      ['ACCESS_PERMISSIONS', 'Permissions'],
      ['AUDIT_LOG', 'Audit log'],
    ],
  },
  {
    code: 'BILLING',
    label: 'Billing',
    area: 'settings',
    items: [
      ['BILLING_PLAN', 'Plan'],
      ['BILLING_INVOICE', 'Invoices'],
    ],
  },
  {
    code: 'SUPPORT',
    label: 'Help',
    area: 'settings',
    items: [
      ['SUPPORT_FEEDBACK', 'Feedback'],
      ['SUPPORT_REPORT', 'Report a problem'],
    ],
  },
];

const EMPLOYEE_MENU: Group[] = (
  [
    ['EMP_COMPANY_STRUCTURE', 'My team'],
    ['PROJECT_PROJECTS', 'My projects'],
    ['EMP_TIMESHEET', 'Timesheet'],
    ['EMP_REIMBURSEMENT', 'Reimbursements'],
    ['EMP_LETTERS', 'My letters'],
    ['ANNOUNCEMENT', 'Announcements'],
  ] as Item[]
).map(([code, label]) => ({ code, label, area: 'main', items: [] }));

export class AddMenuLayout1797440000000 implements MigrationInterface {
  name = 'AddMenuLayout1797440000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // "modules" is read on every sign-in: give up rather than queue behind a lock.
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(
      `ALTER TABLE "modules"
         ADD COLUMN IF NOT EXISTS "menu_parent_id" uuid
           REFERENCES "modules" ("id") ON DELETE SET NULL,
         ADD COLUMN IF NOT EXISTS "menu_label" varchar(150),
         ADD COLUMN IF NOT EXISTS "menu_order" integer,
         ADD COLUMN IF NOT EXISTS "menu_area" varchar(20)`,
    );
    await this.arrange(queryRunner, 'ADMIN', ADMIN_MENU);
    await this.arrange(queryRunner, 'EMPLOYEE', EMPLOYEE_MENU);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "modules"
         DROP COLUMN IF EXISTS "menu_area",
         DROP COLUMN IF EXISTS "menu_order",
         DROP COLUMN IF EXISTS "menu_label",
         DROP COLUMN IF EXISTS "menu_parent_id"`,
    );
  }

  private async arrange(
    queryRunner: QueryRunner,
    app: string,
    groups: Group[],
  ): Promise<void> {
    for (const [groupIndex, group] of groups.entries()) {
      await queryRunner.query(
        `UPDATE "modules" m
            SET "menu_parent_id" = NULL, "menu_label" = $3, "menu_order" = $4, "menu_area" = $5
           FROM "app" a
          WHERE a."id" = m."app_id" AND a."name" = $1 AND m."code" = $2`,
        [app, group.code, group.label, groupIndex + 1, group.area],
      );
      for (const [itemIndex, [code, label]] of group.items.entries()) {
        await queryRunner.query(
          `UPDATE "modules" m
              SET "menu_parent_id" = g."id", "menu_label" = $4, "menu_order" = $5, "menu_area" = NULL
             FROM "app" a, "modules" g
            WHERE a."id" = m."app_id" AND a."name" = $1 AND m."code" = $2
              AND g."app_id" = a."id" AND g."code" = $3`,
          [app, code, group.code, label, itemIndex + 1],
        );
      }
    }
  }
}
