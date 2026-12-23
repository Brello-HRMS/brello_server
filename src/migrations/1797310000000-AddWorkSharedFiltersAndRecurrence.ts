import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Shared vs private saved filters, and recurring tasks.
 * Filters that already exist were visible to the whole project, so they are
 * marked shared to keep them visible; new filters default to private.
 */
export class AddWorkSharedFiltersAndRecurrence1797310000000 implements MigrationInterface {
  name = 'AddWorkSharedFiltersAndRecurrence1797310000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "work_saved_filters"
        ADD COLUMN IF NOT EXISTS "is_shared" boolean NOT NULL DEFAULT false;
      UPDATE "work_saved_filters" SET "is_shared" = true;

      ALTER TABLE "work_tasks"
        ADD COLUMN IF NOT EXISTS "recurrence" jsonb,
        ADD COLUMN IF NOT EXISTS "recurrence_next_date" date,
        ADD COLUMN IF NOT EXISTS "recurrence_source_id" uuid;
      CREATE INDEX IF NOT EXISTS "IDX_work_tasks_recurrence_due"
        ON "work_tasks" ("recurrence_next_date")
        WHERE "recurrence_next_date" IS NOT NULL;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS "IDX_work_tasks_recurrence_due";
      ALTER TABLE "work_tasks"
        DROP COLUMN IF EXISTS "recurrence_source_id",
        DROP COLUMN IF EXISTS "recurrence_next_date",
        DROP COLUMN IF EXISTS "recurrence";
      ALTER TABLE "work_saved_filters" DROP COLUMN IF EXISTS "is_shared";
    `);
  }
}
