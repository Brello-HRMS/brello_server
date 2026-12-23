import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateWorkModuleTables1797250000000 implements MigrationInterface {
  name = 'CreateWorkModuleTables1797250000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "work_projects" (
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
        "name" character varying(120) NOT NULL,
        "key_prefix" character varying(12) NOT NULL,
        "owner_id" uuid NOT NULL,
        "color" character varying(24) NOT NULL DEFAULT '#6d28d9',
        "health_status" character varying(32) NOT NULL DEFAULT 'ON_TRACK',
        "task_seq" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_work_projects" PRIMARY KEY ("id")
      );
      CREATE INDEX IF NOT EXISTS "IDX_work_projects_org_key"
        ON "work_projects" ("organization_id", "key_prefix");

      CREATE TABLE IF NOT EXISTS "work_workflow_statuses" (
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
        "name" character varying(80) NOT NULL,
        "category" character varying(24) NOT NULL DEFAULT 'TODO',
        "color" character varying(24) NOT NULL DEFAULT '#6366f1',
        "position" integer NOT NULL DEFAULT 0,
        "wip_limit" integer,
        "is_default" boolean NOT NULL DEFAULT false,
        CONSTRAINT "PK_work_workflow_statuses" PRIMARY KEY ("id")
      );
      CREATE INDEX IF NOT EXISTS "IDX_work_statuses_org_proj_pos"
        ON "work_workflow_statuses" ("organization_id", "project_id", "position");

      CREATE TABLE IF NOT EXISTS "work_custom_field_definitions" (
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
        "key" character varying(64) NOT NULL,
        "label" character varying(100) NOT NULL,
        "field_type" character varying(24) NOT NULL DEFAULT 'TEXT',
        "options" jsonb NOT NULL DEFAULT '[]',
        "is_required" boolean NOT NULL DEFAULT false,
        "show_on_card" boolean NOT NULL DEFAULT true,
        "position" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_work_custom_field_definitions" PRIMARY KEY ("id")
      );
      CREATE INDEX IF NOT EXISTS "IDX_work_fields_org_proj_pos"
        ON "work_custom_field_definitions" ("organization_id", "project_id", "position");

      CREATE TABLE IF NOT EXISTS "work_tasks" (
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
        "task_key" character varying(32) NOT NULL,
        "parent_task_id" uuid,
        "status_id" uuid NOT NULL,
        "task_type" character varying(24) NOT NULL DEFAULT 'TASK',
        "title" character varying(255) NOT NULL,
        "priority" character varying(20) NOT NULL DEFAULT 'MEDIUM',
        "assignee_id" uuid,
        "reporter_id" uuid NOT NULL,
        "due_date" date,
        "position" double precision NOT NULL DEFAULT 0,
        "is_flagged" boolean NOT NULL DEFAULT false,
        "labels" jsonb NOT NULL DEFAULT '[]',
        "custom_values" jsonb NOT NULL DEFAULT '{}',
        CONSTRAINT "PK_work_tasks" PRIMARY KEY ("id")
      );
      CREATE INDEX IF NOT EXISTS "IDX_work_tasks_org_proj_status"
        ON "work_tasks" ("organization_id", "project_id", "status_id");
      CREATE INDEX IF NOT EXISTS "IDX_work_tasks_org_assignee"
        ON "work_tasks" ("organization_id", "assignee_id");

      CREATE TABLE IF NOT EXISTS "work_task_activities" (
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
        "task_id" uuid NOT NULL,
        "actor_id" uuid NOT NULL,
        "action" character varying(60) NOT NULL,
        "field_name" character varying(80),
        "old_value" text,
        "new_value" text,
        CONSTRAINT "PK_work_task_activities" PRIMARY KEY ("id")
      );
      CREATE INDEX IF NOT EXISTS "IDX_work_activities_org_task"
        ON "work_task_activities" ("organization_id", "task_id", "created_at");

      CREATE TABLE IF NOT EXISTS "work_task_comments" (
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
        "task_id" uuid NOT NULL,
        "author_id" uuid NOT NULL,
        "body" text NOT NULL,
        "is_internal" boolean NOT NULL DEFAULT false,
        CONSTRAINT "PK_work_task_comments" PRIMARY KEY ("id")
      );
      CREATE INDEX IF NOT EXISTS "IDX_work_comments_org_task"
        ON "work_task_comments" ("organization_id", "task_id", "created_at");

      INSERT INTO "app" ("name", "description", "icon", "priority", "status")
      VALUES ('WORK', 'Work & Project Management', 'Kanban', 3, 'ACTIVE')
      ON CONFLICT ("name") DO NOTHING;

      INSERT INTO "modules" ("name", "code", "app_id", "wbs_code", "type", "icon", "path", "status")
      SELECT 'Work & Tasks', 'WORK_BOARD', a."id", '1', 'mod', 'Kanban', '/work', 'ACTIVE'
      FROM "app" a
      WHERE a."name" = 'WORK'
      ON CONFLICT ("app_id", "code") DO NOTHING;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE IF EXISTS "work_task_comments";
      DROP TABLE IF EXISTS "work_task_activities";
      DROP TABLE IF EXISTS "work_tasks";
      DROP TABLE IF EXISTS "work_custom_field_definitions";
      DROP TABLE IF EXISTS "work_workflow_statuses";
      DROP TABLE IF EXISTS "work_projects";
    `);
  }
}
