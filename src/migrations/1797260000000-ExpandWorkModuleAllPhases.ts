import { MigrationInterface, QueryRunner } from 'typeorm';

export class ExpandWorkModuleAllPhases1797260000000
  implements MigrationInterface
{
  name = 'ExpandWorkModuleAllPhases1797260000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "work_workflow_statuses"
        ADD COLUMN IF NOT EXISTS "allowed_next_status_ids" jsonb,
        ADD COLUMN IF NOT EXISTS "require_resolution" boolean NOT NULL DEFAULT false;

      ALTER TABLE "work_tasks"
        ADD COLUMN IF NOT EXISTS "sprint_id" uuid,
        ADD COLUMN IF NOT EXISTS "epic_id" uuid,
        ADD COLUMN IF NOT EXISTS "start_date" date,
        ADD COLUMN IF NOT EXISTS "story_points" integer,
        ADD COLUMN IF NOT EXISTS "logged_minutes" integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "resolution" character varying(64),
        ADD COLUMN IF NOT EXISTS "is_triage" boolean NOT NULL DEFAULT false;

      CREATE TABLE IF NOT EXISTS "work_sprints" (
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
        "project_id" uuid NOT NULL,
        "name" character varying(120) NOT NULL,
        "goal" text,
        "start_date" date,
        "end_date" date,
        "sprint_status" character varying(24) NOT NULL DEFAULT 'PLANNED',
        "completed_points" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_work_sprints" PRIMARY KEY ("id")
      );
      CREATE INDEX IF NOT EXISTS "IDX_work_sprints_org_proj"
        ON "work_sprints" ("organization_id", "project_id", "status");

      CREATE TABLE IF NOT EXISTS "work_task_links" (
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
        "project_id" uuid NOT NULL,
        "source_task_id" uuid NOT NULL,
        "target_task_id" uuid NOT NULL,
        "link_type" character varying(24) NOT NULL DEFAULT 'BLOCKS',
        CONSTRAINT "PK_work_task_links" PRIMARY KEY ("id")
      );

      CREATE TABLE IF NOT EXISTS "work_automation_rules" (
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
        "project_id" uuid NOT NULL,
        "name" character varying(120) NOT NULL,
        "trigger_type" character varying(40) NOT NULL,
        "conditions" jsonb NOT NULL DEFAULT '{}',
        "actions" jsonb NOT NULL DEFAULT '{}',
        "is_enabled" boolean NOT NULL DEFAULT true,
        CONSTRAINT "PK_work_automation_rules" PRIMARY KEY ("id")
      );

      CREATE TABLE IF NOT EXISTS "work_space_pages" (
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
        "project_id" uuid NOT NULL,
        "parent_page_id" uuid,
        "title" character varying(180) NOT NULL,
        "content" text NOT NULL DEFAULT '',
        "author_id" uuid NOT NULL,
        "is_verified" boolean NOT NULL DEFAULT false,
        CONSTRAINT "PK_work_space_pages" PRIMARY KEY ("id")
      );

      CREATE TABLE IF NOT EXISTS "work_time_logs" (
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
        "project_id" uuid NOT NULL,
        "task_id" uuid NOT NULL,
        "user_id" uuid NOT NULL,
        "minutes" integer NOT NULL,
        "is_billable" boolean NOT NULL DEFAULT true,
        "note" text,
        "logged_date" date NOT NULL,
        CONSTRAINT "PK_work_time_logs" PRIMARY KEY ("id")
      );
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE IF EXISTS "work_time_logs";
      DROP TABLE IF EXISTS "work_space_pages";
      DROP TABLE IF EXISTS "work_automation_rules";
      DROP TABLE IF EXISTS "work_task_links";
      DROP TABLE IF EXISTS "work_sprints";
    `);
  }
}
