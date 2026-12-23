import { MigrationInterface, QueryRunner } from 'typeorm';

/** Indexes for sprint, sub-item, epic and per-project time-log lookups */
export class AddWorkPerformanceIndexes1797290000000 implements MigrationInterface {
  name = 'AddWorkPerformanceIndexes1797290000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_work_tasks_org_sprint"
        ON "work_tasks" ("organization_id", "sprint_id");
      CREATE INDEX IF NOT EXISTS "IDX_work_tasks_parent"
        ON "work_tasks" ("parent_task_id");
      CREATE INDEX IF NOT EXISTS "IDX_work_tasks_org_epic"
        ON "work_tasks" ("organization_id", "epic_id");
      CREATE INDEX IF NOT EXISTS "IDX_work_time_logs_org_project"
        ON "work_time_logs" ("organization_id", "project_id");
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS "IDX_work_time_logs_org_project";
      DROP INDEX IF EXISTS "IDX_work_tasks_org_epic";
      DROP INDEX IF EXISTS "IDX_work_tasks_parent";
      DROP INDEX IF EXISTS "IDX_work_tasks_org_sprint";
    `);
  }
}
