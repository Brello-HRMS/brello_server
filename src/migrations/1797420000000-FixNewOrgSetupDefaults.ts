import { MigrationInterface, QueryRunner } from 'typeorm';
import { ensureDefaultEmployeeRole } from '../modules/role/utils/default-employee-role';

/**
 * Fixes from the 2026-12-24 quality run of a brand-new organisation:
 *
 * 1. organization_profile.phone may be empty. Signup doesn't ask for a phone,
 *    and company setup failed with "phone cannot be null".
 * 2. Spelling: role "Organization Onwer", module "Adminstration".
 * 3. Employee-app modules REIMBURSEMENT and PROJECT_TIMESHEET become
 *    EMP_REIMBURSEMENT and EMP_TIMESHEET (as seeded in v2). Sharing the admin
 *    code let an Employee-app "update" grant approve and pay claims through
 *    /admin/reimbursements. Server and web app already accept both codes.
 * 4. The WORK app was in no plan, so no organisation could open Work. It is
 *    added to every active plan, and to the Owner role of every organisation
 *    on one of those plans.
 * 5. Every organisation gets a default Employee role, and active or invited
 *    employees left with no role at all (they saw "No active roles
 *    assigned") are given it.
 */
export class FixNewOrgSetupDefaults1797420000000 implements MigrationInterface {
  name = 'FixNewOrgSetupDefaults1797420000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Optional organisation phone
    await queryRunner.query(
      `ALTER TABLE "organization_profile" ALTER COLUMN "phone" DROP NOT NULL`,
    );

    // 2. Spelling
    await queryRunner.query(
      `UPDATE "role" SET "name" = 'Organization Owner' WHERE "name" = 'Organization Onwer'`,
    );
    await queryRunner.query(
      `UPDATE "role" SET "description" = replace("description", 'Onwer', 'Owner') WHERE "description" LIKE '%Onwer%'`,
    );
    await queryRunner.query(
      `UPDATE "modules" SET "name" = 'Administration' WHERE "name" = 'Adminstration'`,
    );

    // 3. Employee-app module codes
    for (const [from, to] of [
      ['REIMBURSEMENT', 'EMP_REIMBURSEMENT'],
      ['PROJECT_TIMESHEET', 'EMP_TIMESHEET'],
    ]) {
      await queryRunner.query(
        `UPDATE "modules" m SET "code" = $2
           FROM "app" a
          WHERE m."app_id" = a."id" AND a."name" = 'EMPLOYEE' AND m."code" = $1
            AND NOT EXISTS (
              SELECT 1 FROM "modules" x WHERE x."app_id" = m."app_id" AND x."code" = $2
            )`,
        [from, to],
      );
    }

    // 4. WORK app in every active plan
    const work = (await queryRunner.query(
      `SELECT a."id" AS app_id, m."id" AS module_id
         FROM "app" a
         JOIN "modules" m ON m."app_id" = a."id" AND m."code" = 'WORK_BOARD'
        WHERE a."name" = 'WORK'
        LIMIT 1`,
    )) as Array<{ app_id: string; module_id: string }>;
    if (work.length) {
      const { app_id: workAppId, module_id: workModuleId } = work[0];
      await queryRunner.query(
        `INSERT INTO "plan_app" ("plan_id", "app_id", "is_active", "status")
         SELECT p."id", $1::uuid, true, 'ACTIVE' FROM "plan" p WHERE p."status" = 'ACTIVE'
         ON CONFLICT ("plan_id", "app_id") DO UPDATE SET "is_active" = true, "status" = 'ACTIVE'`,
        [workAppId],
      );
      await queryRunner.query(
        `INSERT INTO "plan_module" ("plan_id", "module_id", "enabled", "status")
         SELECT p."id", $1::uuid, true, 'ACTIVE' FROM "plan" p WHERE p."status" = 'ACTIVE'
         ON CONFLICT ("plan_id", "module_id") DO UPDATE SET "enabled" = true, "status" = 'ACTIVE'`,
        [workModuleId],
      );
      await queryRunner.query(
        `INSERT INTO "plan_module_action" ("plan_id", "module_id", "action_id", "enabled", "status")
         SELECT p."id", $1::uuid, ac."id", true, 'ACTIVE'
           FROM "plan" p CROSS JOIN "actions" ac
          WHERE p."status" = 'ACTIVE' AND ac."status" = 'ACTIVE'
         ON CONFLICT ("plan_id", "module_id", "action_id") DO UPDATE SET "enabled" = true, "status" = 'ACTIVE'`,
        [workModuleId],
      );
      // Enterprises of organisations subscribed to an active plan
      await queryRunner.query(
        `INSERT INTO "enterprise_app" ("enterprise_id", "app_id", "status")
         SELECT e."id", $1::uuid, 'ACTIVE'
           FROM "enterprise" e
          WHERE EXISTS (
            SELECT 1 FROM "organizations" o
              JOIN "organization_subscription" s ON s."organization_id" = o."id" AND s."status" = 'ACTIVE'
              JOIN "plan" p ON p."id" = s."plan_id" AND p."status" = 'ACTIVE'
             WHERE o."enterprise_id" = e."id"
          )
         ON CONFLICT ("enterprise_id", "app_id") DO UPDATE SET "status" = 'ACTIVE'`,
        [workAppId],
      );
      // Owners get every module of their plan's apps, so linking the app is enough.
      await queryRunner.query(
        `INSERT INTO "role_apps" ("role_id", "app_id")
         SELECT r."id", $1::uuid FROM "role" r
          WHERE r."organization_id" IS NOT NULL AND r."status" = 'ACTIVE'
            AND UPPER(COALESCE(r."code", r."name")) = 'OWNER'
            AND NOT EXISTS (
              SELECT 1 FROM "role_apps" ra WHERE ra."role_id" = r."id" AND ra."app_id" = $1
            )`,
        [workAppId],
      );
    }

    // 5. Default Employee role, and employees stuck without any role
    const orgs = (await queryRunner.query(
      `SELECT o."id", o."enterprise_id",
              (SELECT s."plan_id" FROM "organization_subscription" s
                WHERE s."organization_id" = o."id" AND s."status" = 'ACTIVE'
                ORDER BY s."created_at" DESC LIMIT 1) AS plan_id
         FROM "organizations" o
        WHERE NOT EXISTS (
          SELECT 1 FROM "role" r
           WHERE r."organization_id" = o."id" AND r."status" = 'ACTIVE'
             AND (UPPER(r."code") = 'EMPLOYEE' OR UPPER(r."name") = 'EMPLOYEE')
        )`,
    )) as Array<{
      id: string;
      enterprise_id: string | null;
      plan_id: string | null;
    }>;
    const hasApps = (await queryRunner.query(
      `SELECT 1 FROM "app" WHERE "name" IN ('ADMIN', 'EMPLOYEE') AND "status" = 'ACTIVE' LIMIT 1`,
    )) as unknown[];
    for (const org of hasApps.length ? orgs : []) {
      await ensureDefaultEmployeeRole(queryRunner.manager, {
        organizationId: org.id,
        enterpriseId: org.enterprise_id,
        planId: org.plan_id,
      });
    }

    await queryRunner.query(
      `INSERT INTO "user_role_map" ("user_id", "role_id", "organization_id")
       SELECT u."id", r."id", u."organization_id"
         FROM "users" u
         JOIN "user_profile" up ON up."id" = u."user_profile_id"
         JOIN LATERAL (
           SELECT r2."id" FROM "role" r2
            WHERE r2."organization_id" = u."organization_id" AND r2."status" = 'ACTIVE'
              AND (UPPER(r2."code") = 'EMPLOYEE' OR UPPER(r2."name") = 'EMPLOYEE')
            ORDER BY r2."created_at" LIMIT 1
         ) r ON true
        WHERE u."organization_id" IS NOT NULL
          AND u."deleted_at" IS NULL
          AND COALESCE(u."is_platform_admin", false) = false
          AND up."employee_status" IN ('ACTIVE', 'INVITED')
          AND NOT EXISTS (
            SELECT 1 FROM "user_role_map" m
             WHERE m."user_id" = u."id" AND m."organization_id" = u."organization_id"
          )`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Data fixes (spelling, Work access, Employee roles) are kept. Restore
    // the module codes; the phone column stays nullable because rows may
    // already have no phone.
    for (const [from, to] of [
      ['EMP_REIMBURSEMENT', 'REIMBURSEMENT'],
      ['EMP_TIMESHEET', 'PROJECT_TIMESHEET'],
    ]) {
      await queryRunner.query(
        `UPDATE "modules" m SET "code" = $2
           FROM "app" a
          WHERE m."app_id" = a."id" AND a."name" = 'EMPLOYEE' AND m."code" = $1`,
        [from, to],
      );
    }
  }
}
