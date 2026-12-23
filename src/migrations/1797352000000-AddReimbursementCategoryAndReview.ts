import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Reimbursement claims get an optional category (Travel, Food, ...), and every
 * approve/reject decision records who made it and when — needed for the short
 * "undo" window, which must also cover rejections (approved_by/at are only set
 * on approval).
 */
export class AddReimbursementCategoryAndReview1797352000000 implements MigrationInterface {
  name = 'AddReimbursementCategoryAndReview1797352000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "reimbursement"
        ADD COLUMN IF NOT EXISTS "category" varchar(40),
        ADD COLUMN IF NOT EXISTS "reviewed_by" uuid,
        ADD COLUMN IF NOT EXISTS "reviewed_at" timestamp;

      CREATE INDEX IF NOT EXISTS "idx_reimbursement_category"
        ON "reimbursement" ("organization_id", "category")
        WHERE "deleted_at" IS NULL;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS "idx_reimbursement_category";
      ALTER TABLE "reimbursement"
        DROP COLUMN IF EXISTS "reviewed_at",
        DROP COLUMN IF EXISTS "reviewed_by",
        DROP COLUMN IF EXISTS "category";
    `);
  }
}
