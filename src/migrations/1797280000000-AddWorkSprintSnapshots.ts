import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddWorkSprintSnapshots1797280000000 implements MigrationInterface {
  name = 'AddWorkSprintSnapshots1797280000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "work_sprint_snapshots" (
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
        "sprint_id" uuid NOT NULL,
        "project_id" uuid NOT NULL,
        "snapshot_date" date NOT NULL,
        "total_points" integer NOT NULL DEFAULT 0,
        "remaining_points" integer NOT NULL DEFAULT 0,
        "total_tasks" integer NOT NULL DEFAULT 0,
        "remaining_tasks" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_work_sprint_snapshots" PRIMARY KEY ("id")
      );
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_work_sprint_snapshots_sprint_date"
        ON "work_sprint_snapshots" ("sprint_id", "snapshot_date");
      CREATE INDEX IF NOT EXISTS "IDX_work_sprint_snapshots_org_proj"
        ON "work_sprint_snapshots" ("organization_id", "project_id");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "work_sprint_snapshots";`);
  }
}
