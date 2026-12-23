import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Per-project Simple / Sprints mode. Simple projects hide the backlog, sprints
 * and story points. Existing projects keep sprints on, so nothing changes for
 * them; the webapp creates new projects in Simple mode unless Sprints is picked.
 */
export class AddWorkProjectSprintsEnabled1797330000000 implements MigrationInterface {
  name = 'AddWorkProjectSprintsEnabled1797330000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "work_projects"
        ADD COLUMN IF NOT EXISTS "sprints_enabled" boolean NOT NULL DEFAULT true;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "work_projects" DROP COLUMN IF EXISTS "sprints_enabled"`,
    );
  }
}
