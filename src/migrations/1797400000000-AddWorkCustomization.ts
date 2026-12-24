import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * WORK customization.
 * - work_projects.task_types / priorities / tab_settings: per-project lists;
 *   null keeps the built-in defaults, so existing projects are unchanged.
 * - work_user_preferences: one person's layout per project (card fields,
 *   grouping, sorting, list columns, default tab), stored server-side so it
 *   follows them across devices.
 */
export class AddWorkCustomization1797400000000 implements MigrationInterface {
  name = 'AddWorkCustomization1797400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "work_projects"
        ADD COLUMN IF NOT EXISTS "task_types" jsonb,
        ADD COLUMN IF NOT EXISTS "priorities" jsonb,
        ADD COLUMN IF NOT EXISTS "tab_settings" jsonb;
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "work_user_preferences" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "enterprise_id" uuid,
        "organization_id" uuid,
        "status" character varying NOT NULL DEFAULT 'ACTIVE',
        "code" character varying(50),
        "description" text,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        "modified_by" uuid,
        "modified_at" TIMESTAMP,
        "deleted_by" uuid,
        "deleted_at" TIMESTAMP,
        "user_id" uuid NOT NULL,
        "project_id" uuid NOT NULL,
        "prefs" jsonb NOT NULL DEFAULT '{}',
        CONSTRAINT "PK_work_user_preferences" PRIMARY KEY ("id")
      );
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_work_user_prefs_user_project"
        ON "work_user_preferences" ("user_id", "project_id");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "work_user_preferences"`);
    await queryRunner.query(`
      ALTER TABLE "work_projects"
        DROP COLUMN IF EXISTS "tab_settings",
        DROP COLUMN IF EXISTS "priorities",
        DROP COLUMN IF EXISTS "task_types";
    `);
  }
}
