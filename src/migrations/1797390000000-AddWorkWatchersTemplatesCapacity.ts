import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * WORK round: watchers, task templates and team workload.
 * - work_tasks.watcher_ids: people who asked to hear about a task's changes.
 * - work_task_templates: reusable task presets (with sub-items) per project.
 * - work_projects.workload_capacity: per-person weekly limit the workload view
 *   flags against (story points in Sprints mode, tasks in Simple mode).
 */
export class AddWorkWatchersTemplatesCapacity1797390000000 implements MigrationInterface {
  name = 'AddWorkWatchersTemplatesCapacity1797390000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "work_tasks"
        ADD COLUMN IF NOT EXISTS "watcher_ids" jsonb NOT NULL DEFAULT '[]';
    `);
    await queryRunner.query(`
      ALTER TABLE "work_projects"
        ADD COLUMN IF NOT EXISTS "workload_capacity" integer NOT NULL DEFAULT 10;
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "work_task_templates" (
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
        "project_id" uuid NOT NULL,
        "owner_id" uuid NOT NULL,
        "name" character varying(80) NOT NULL,
        "title" character varying(255) NOT NULL,
        "task_type" character varying(24) NOT NULL DEFAULT 'TASK',
        "priority" character varying(20) NOT NULL DEFAULT 'MEDIUM',
        "story_points" integer,
        "labels" jsonb NOT NULL DEFAULT '[]',
        "sub_items" jsonb NOT NULL DEFAULT '[]',
        CONSTRAINT "PK_work_task_templates" PRIMARY KEY ("id")
      );
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_work_templates_org_proj"
        ON "work_task_templates" ("organization_id", "project_id");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "work_task_templates"`);
    await queryRunner.query(
      `ALTER TABLE "work_projects" DROP COLUMN IF EXISTS "workload_capacity"`,
    );
    await queryRunner.query(
      `ALTER TABLE "work_tasks" DROP COLUMN IF EXISTS "watcher_ids"`,
    );
  }
}
