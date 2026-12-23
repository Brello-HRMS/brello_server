import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Lets people order WORK doc pages by dragging them. Existing pages keep the
 * alphabetical order they were shown in, numbered within each parent.
 */
export class AddWorkPagePosition1797320000000 implements MigrationInterface {
  name = 'AddWorkPagePosition1797320000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "work_space_pages"
        ADD COLUMN IF NOT EXISTS "position" double precision NOT NULL DEFAULT 0;
      UPDATE "work_space_pages" p
        SET "position" = r.rn
        FROM (
          SELECT id, ROW_NUMBER() OVER (
            PARTITION BY project_id, parent_page_id ORDER BY lower(title), created_at
          ) AS rn
          FROM "work_space_pages"
        ) r
        WHERE p.id = r.id;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "work_space_pages" DROP COLUMN IF EXISTS "position"`,
    );
  }
}
