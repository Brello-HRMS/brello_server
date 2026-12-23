import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddWorkAttachmentsFiltersAndEmail1797270000000
  implements MigrationInterface
{
  name = 'AddWorkAttachmentsFiltersAndEmail1797270000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "work_projects"
        ADD COLUMN IF NOT EXISTS "inbound_email_token" character varying(64);

      CREATE TABLE IF NOT EXISTS "work_saved_filters" (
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
        "owner_id" uuid NOT NULL,
        "name" character varying(80) NOT NULL,
        "query" character varying(255) NOT NULL,
        CONSTRAINT "PK_work_saved_filters" PRIMARY KEY ("id")
      );
      CREATE INDEX IF NOT EXISTS "IDX_work_filters_org_proj"
        ON "work_saved_filters" ("organization_id", "project_id");

      CREATE TABLE IF NOT EXISTS "work_task_attachments" (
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
        "uploaded_by" uuid NOT NULL,
        "file_name" character varying(255) NOT NULL,
        "mime_type" character varying(120),
        "file_size" integer,
        "file_url" text NOT NULL,
        CONSTRAINT "PK_work_task_attachments" PRIMARY KEY ("id")
      );
      CREATE INDEX IF NOT EXISTS "IDX_work_attachments_org_task"
        ON "work_task_attachments" ("organization_id", "task_id");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE IF EXISTS "work_task_attachments";
      DROP TABLE IF EXISTS "work_saved_filters";
    `);
  }
}
